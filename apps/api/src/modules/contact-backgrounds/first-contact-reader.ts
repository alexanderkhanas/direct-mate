import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { GraphHistoryClient, GraphRequestError, RateLimitedError, type GraphMessage } from '../onboarding/history/graph-history.client';
import { graphPausedUntil, pauseGraphReads, recordGraphUsage, USAGE_CEILING } from '../onboarding/history/graph-budget';
import type { BackgroundKind } from './background-kinds';
import { ContactBackgroundsService } from './contact-backgrounds.service';

/** The turn waits this long for the read; past it the read carries on, and a later turn finds what it kept. */
export const FIRST_CONTACT_WAIT_MS = 20_000;
/** The model's share of that time. */
const READER_TIMEOUT_MS = 15_000;
/** The earlier conversation's newest messages read. */
export const FIRST_CONTACT_MESSAGES = 100;
/** Contacts of one store checked per rolling day: a wave of spam can't spend the app's Meta budget. */
export const MAX_FIRST_CONTACT_READS_PER_DAY = 100;
/** After a failure, the same contact is tried again no sooner than this. */
const RETRY_AFTER_MS = 10 * 60 * 1000;
/** Our time of a saved message is when it arrived; Meta's is when it was sent, a little earlier. */
const HELD_SLACK_MS = 60 * 1000;

/** One turn, as the read needs it. */
export interface FirstContactTurn {
  tenantId: string;
  customerId: string;
  mode: 'live' | 'demo' | 'dry_run';
  /** The trace source: only a real Instagram turn reads (`instagram`, `instagram_dry_run`). */
  source: string;
  timezone: string;
  agency: { name: string; services: string[] };
}

export type FirstContactOutcome =
  | { status: 'skipped'; reason: string }
  /** No earlier conversation, or nothing in it before what we hold: a new contact. Checked. */
  | { status: 'none' }
  /** Read and kept. */
  | { status: 'read'; kind: BackgroundKind }
  /** Graph or the model failed: nothing kept, the contact unchecked, tried again later. */
  | { status: 'failed'; error: string }
  /** Still reading when the turn stopped waiting. */
  | { status: 'pending' };

/**
 * The messages of an earlier conversation from before what we hold of it (stage 5a): the agent already sees what we
 * hold in full. Cut at the oldest message we hold that Meta also returns (by id); when none is among them, at the
 * oldest message we hold for the contact, by time.
 */
export function olderThanHeld(messages: readonly GraphMessage[], held: { mids: ReadonlySet<string>; earliest: Date | null }): GraphMessage[] {
  const heldTimes = messages.filter((m) => held.mids.has(m.id)).map((m) => Date.parse(m.created_time));
  const cut =
    heldTimes.length > 0 ? Math.min(...heldTimes) : held.earliest ? held.earliest.getTime() - HELD_SLACK_MS : Number.POSITIVE_INFINITY;
  return messages.filter((m) => !held.mids.has(m.id) && Date.parse(m.created_time) < cut);
}

/**
 * The read on first contact (stage 5a, docs/agency-agent): when someone the setup's batch didn't cover writes to an
 * agency store, their earlier Instagram conversation is read once, before the engagement screen, and kept as a
 * background like the batch's (`ContactBackgroundsService`). Only for real Instagram turns (live or learning) of a
 * store whose owner allowed reading the Direct; never the test chat or the simulator. Nothing earlier (a new contact)
 * is no model call. A failure, a timeout or Meta's budget pause keeps nothing and leaves the contact unchecked, so the
 * next message tries again; the turn goes on without a background either way.
 */
@Injectable()
export class FirstContactReader {
  private readonly logger = new Logger(FirstContactReader.name);
  /** Reads under way, per contact: messages that arrive together share one read. In memory: a single replica. */
  private readonly inFlight = new Map<string, Promise<FirstContactOutcome>>();
  private readonly failedAt = new Map<string, number>();
  /** How long a turn waits; tests shorten it. */
  waitMs = FIRST_CONTACT_WAIT_MS;

  constructor(
    private readonly dataSource: DataSource,
    private readonly graph: GraphHistoryClient,
    private readonly backgrounds: ContactBackgroundsService,
  ) {}

  /** Reads the contact's earlier conversation if it is due. Never throws; waits at most `waitMs`. */
  async ensure(turn: FirstContactTurn): Promise<FirstContactOutcome> {
    if (turn.mode !== 'live' && turn.mode !== 'dry_run') return { status: 'skipped', reason: 'mode' };
    if (turn.source !== 'instagram' && turn.source !== 'instagram_dry_run') return { status: 'skipped', reason: 'source' };
    const failed = this.failedAt.get(turn.customerId);
    if (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS) return { status: 'skipped', reason: 'failed_recently' };

    let work = this.inFlight.get(turn.customerId);
    if (!work) {
      work = this.read(turn).finally(() => this.inFlight.delete(turn.customerId));
      this.inFlight.set(turn.customerId, work);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<FirstContactOutcome>((resolve) => {
      timer = setTimeout(() => resolve({ status: 'pending' }), this.waitMs);
    });
    try {
      return await Promise.race([work, waited]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async read(turn: FirstContactTurn): Promise<FirstContactOutcome> {
    try {
      const [contact]: Array<{
        channel: string;
        external_user_id: string;
        username: string | null;
        full_name: string | null;
        background_checked_at: Date | null;
        has_row: boolean;
        may_read: boolean | null;
        checked_today: number;
      }> = await this.dataSource.query(
        `SELECT cu.channel, cu.external_user_id, cu.username, cu.full_name, cu.background_checked_at,
                EXISTS (SELECT 1 FROM contact_backgrounds b
                         WHERE b.tenant_id = cu.tenant_id AND b.channel = cu.channel AND b.external_user_id = cu.external_user_id) AS has_row,
                (SELECT ts.direct_read_allowed_at IS NOT NULL FROM tenant_settings ts WHERE ts.tenant_id = cu.tenant_id) AS may_read,
                (SELECT count(*)::int FROM customers q
                  WHERE q.tenant_id = cu.tenant_id AND q.background_checked_at > now() - interval '1 day') AS checked_today
           FROM customers cu
          WHERE cu.id = $1 AND cu.tenant_id = $2`,
        [turn.customerId, turn.tenantId],
      );
      if (!contact) return { status: 'skipped', reason: 'no_contact' };
      if (contact.channel !== 'instagram') return { status: 'skipped', reason: 'channel' };
      if (contact.background_checked_at) return { status: 'skipped', reason: 'checked' };
      if (contact.has_row) return { status: 'skipped', reason: 'has_background' };
      if (!contact.may_read) return { status: 'skipped', reason: 'no_permission' };
      if (contact.checked_today >= MAX_FIRST_CONTACT_READS_PER_DAY) return { status: 'skipped', reason: 'daily_cap' };
      if (await graphPausedUntil(this.dataSource)) return { status: 'skipped', reason: 'budget' };

      const account = await this.graph.account(turn.tenantId);
      if (!account) return { status: 'skipped', reason: 'no_instagram' };
      const found = await this.graph.conversationWith(account, contact.external_user_id);
      if (found.usage !== null) await recordGraphUsage(this.dataSource, found.usage);
      if (!found.conversation) {
        await this.markChecked(turn);
        return { status: 'none' };
      }
      const { messages, usage } = await this.graph.messages(account, found.conversation.id, {
        limit: FIRST_CONTACT_MESSAGES,
        stopAtUsage: USAGE_CEILING,
      });
      if (usage !== null) await recordGraphUsage(this.dataSource, usage);

      const older = olderThanHeld(messages, await this.held(turn));
      if (older.length === 0) {
        await this.markChecked(turn);
        return { status: 'none' };
      }
      const names = [
        contact.username,
        contact.full_name,
        ...(found.conversation.participants?.data ?? []).filter((p) => p.id !== account.accountId).flatMap((p) => [p.username, p.name]),
      ].filter((n): n is string => !!n);
      const outcome = await this.backgrounds.summarise({
        tenantId: turn.tenantId,
        channel: contact.channel,
        externalUserId: contact.external_user_id,
        username: contact.username,
        accountId: account.accountId,
        names: [...new Set(names)],
        messages: older,
        threadUpdatedAt: found.conversation.updated_time ?? null,
        source: 'first_contact',
        timezone: turn.timezone,
        agency: turn.agency,
        timeoutMs: READER_TIMEOUT_MS,
      });
      if (outcome.status === 'failed') {
        this.failedAt.set(turn.customerId, Date.now());
        return { status: 'failed', error: outcome.error };
      }
      await this.markChecked(turn);
      if (outcome.status === 'saved') return { status: 'read', kind: outcome.kind };
      if (outcome.status === 'no_words') return { status: 'read', kind: 'no_words' };
      return { status: 'none' };
    } catch (err) {
      if (err instanceof RateLimitedError) await pauseGraphReads(this.dataSource).catch(() => undefined);
      const message =
        err instanceof GraphRequestError ? `Graph ${err.status}: ${err.message}` : ((err as Error).message ?? String(err));
      this.failedAt.set(turn.customerId, Date.now());
      this.logger.warn(`Reading the earlier conversation of contact ${turn.customerId} failed (the turn goes on): ${message}`);
      return { status: 'failed', error: message.slice(0, 200) };
    }
  }

  /** What we hold of the contact: the ids Meta also has, and the oldest message's time. */
  private async held(turn: FirstContactTurn): Promise<{ mids: Set<string>; earliest: Date | null }> {
    const rows: Array<{ mid: string | null; created_at: Date }> = await this.dataSource.query(
      `SELECT m.external_message_id AS mid, m.created_at
         FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.customer_id = $1 AND c.tenant_id = $2
        ORDER BY m.created_at ASC
        LIMIT 500`,
      [turn.customerId, turn.tenantId],
    );
    return {
      mids: new Set(rows.map((r) => r.mid).filter((m): m is string => !!m)),
      earliest: rows[0] ? new Date(rows[0].created_at) : null,
    };
  }

  private async markChecked(turn: FirstContactTurn): Promise<void> {
    await this.dataSource.query(`UPDATE customers SET background_checked_at = now() WHERE id = $1 AND tenant_id = $2`, [
      turn.customerId,
      turn.tenantId,
    ]);
  }
}
