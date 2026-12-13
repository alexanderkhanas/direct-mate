import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { returnedRows } from '../../common/db';
import { profileRunner } from '../agent/profiles/agent-profile';
import { followUpOf, type FollowUpSetting } from '../agent/profiles/agency/agency-config';

/**
 * Never started later than this after the contact's last message: Instagram lets a business write for 24 hours after
 * it, and a reminder held for approval (hybrid mode) leaves the team four hours to decide.
 */
export const FOLLOW_UP_WINDOW_HOURS = 20;
/** Reminders a store's leads may get in 24 hours: a backstop, not a quota. */
export const FOLLOW_UPS_PER_DAY = 30;
/** A reminder marked due whose turn never ran (a pause, a manager took the chat in the admin) is closed after this. */
const NOT_RUN_AFTER_MINUTES = 30;

export type FollowUpStatus = 'due' | 'drafted' | 'sent' | 'silent' | 'cancelled' | 'failed';

/** A reminder the conversation's next turn is for: `due`, or `drafted` while the team reworks its draft. */
export interface PendingFollowUp {
  id: string;
  status: 'due' | 'drafted';
  /** The agent's message the contact didn't answer. */
  quietSince: Date;
}

interface StoreRow {
  tenant_id: string;
  agent_profile: string | null;
  agency: unknown;
  timezone: string | null;
}

/**
 * One reminder to a lead who stopped answering the agent (docs/agency-agent, stage 7). Every 10 minutes the check finds
 * the conversations due one and marks them (`follow_ups`, status `due`) with their reply timer set: the Instagram poller
 * then runs the turn as it runs any (held for approval in hybrid mode), and the turn runner lets it through though the
 * agent's message is the last one. Whether a reminder fits the conversation is the agent's to read; this check decides
 * only what code knows for sure: the store's setting and hours, Instagram's window, and that the lead is still the
 * agent's (no brief with the team, no manager, nothing waiting on the team).
 *
 * Uses nothing but the database, so the runner, the channel and the simulator can all import it.
 */
@Injectable()
export class FollowUpsService {
  private readonly logger = new Logger(FollowUpsService.name);
  /** An in-memory guard against overlapping checks: production is a single replica. */
  private checking = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick(): Promise<void> {
    if (!this.config.get<boolean>('followUps.workerEnabled') || this.checking) return;
    this.checking = true;
    try {
      await this.closeNotRun();
      await this.markDueAll();
    } catch (err) {
      this.logger.error(`The reminders check failed: ${(err as Error).message}`);
    } finally {
      this.checking = false;
    }
  }

  /** Every store with reminders on, within its hours: the conversations due a reminder are marked and their timer set. */
  async markDueAll(now: Date = new Date()): Promise<number> {
    const stores: StoreRow[] = await this.dataSource.query(
      `SELECT sc.tenant_id, sc.agent_profile, sc.flow_config->'agency' AS agency, t.timezone
         FROM store_configs sc
         JOIN tenants t ON t.id = sc.tenant_id
         JOIN tenant_settings ts ON ts.tenant_id = sc.tenant_id
        WHERE sc.operating_mode IN ('active', 'hybrid') AND ts.direct_reply_allowed_at IS NOT NULL
          AND sc.flow_config->'agency'->'engagement'->'followUp' IS NOT NULL`,
    );
    let marked = 0;
    for (const store of stores) {
      if (!profileRunner(store.agent_profile)?.followUps) continue;
      const setting = followUpOf(store.agency);
      if (!setting || !withinHours(clockIn(now, store.timezone), setting)) continue;
      try {
        marked += await this.markDue(store.tenant_id, setting);
      } catch (err) {
        this.logger.error(`Marking reminders for tenant ${store.tenant_id} failed: ${(err as Error).message}`);
      }
    }
    return marked;
  }

  /**
   * One store's conversations due a reminder, marked and their timer set, in one statement. A conversation qualifies
   * when it is the store's Instagram conversation in the agent's hands, nothing is running or waiting to run there, it
   * never had a reminder, the last message delivered is the agent's and older than the store's hours, the contact wrote
   * within `FOLLOW_UP_WINDOW_HOURS`, nothing waits on the team (an open draft, an open question, an answer not passed
   * on), and the contact is a lead still with the agent: not muted, their brief not with the team and not a job
   * seeker's or a vendor's, and not read by the screen as a current client, a job seeker or a vendor.
   */
  async markDue(tenantId: string, setting: Pick<FollowUpSetting, 'afterHours'>): Promise<number> {
    const [{ count }]: Array<{ count: number }> = await this.dataSource.query(
      `SELECT count(*)::int AS count FROM follow_ups
        WHERE tenant_id = $1 AND mode = 'live' AND created_at > now() - interval '24 hours'`,
      [tenantId],
    );
    const room = FOLLOW_UPS_PER_DAY - count;
    if (room <= 0) return 0;
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `WITH candidates AS (
           SELECT c.id, c.customer_id, last.created_at AS quiet_since
             FROM conversations c
             JOIN customers cu ON cu.id = c.customer_id
             CROSS JOIN LATERAL (
               SELECT m.role, m.created_at FROM messages m
                WHERE m.conversation_id = c.id AND m.delivery_status IS DISTINCT FROM 'failed'
                ORDER BY m.created_at DESC LIMIT 1) last
            WHERE c.tenant_id = $1 AND c.channel = 'instagram' AND c.status = 'active'
              AND c.reply_due_at IS NULL AND (c.processing_until IS NULL OR c.processing_until < now())
              AND last.role = 'assistant' AND last.created_at < now() - make_interval(hours => $2::int)
              AND (SELECT max(u.created_at) FROM messages u WHERE u.conversation_id = c.id AND u.role = 'user')
                    > now() - make_interval(hours => ${FOLLOW_UP_WINDOW_HOURS})
              AND cu.agent_standing IS DISTINCT FROM 'mute'
              AND NOT EXISTS (SELECT 1 FROM follow_ups f WHERE f.conversation_id = c.id)
              AND NOT EXISTS (SELECT 1 FROM reply_drafts d
                               WHERE d.conversation_id = c.id AND d.status IN ('pending', 'approved', 'rework', 'sending'))
              AND NOT EXISTS (SELECT 1 FROM team_questions q
                               WHERE q.conversation_id = c.id
                                 AND (q.status = 'open' OR (q.status = 'answered' AND q.relayed_at IS NULL)))
              AND NOT EXISTS (SELECT 1 FROM lead_briefs b
                               WHERE b.conversation_id = c.id AND (b.status = 'submitted' OR b.kind IN ('job_seeker', 'vendor')))
              AND NOT EXISTS (SELECT 1 FROM conversation_traces t
                               WHERE t.conversation_id = c.id
                                 AND t.guard_results->'engagement'->>'verdict' IN ('client_in_work', 'job_seeker', 'vendor'))
            ORDER BY last.created_at
            LIMIT $3
         ), marked AS (
           INSERT INTO follow_ups (tenant_id, conversation_id, customer_id, mode, status, quiet_since)
           SELECT $1, id, customer_id, 'live', 'due', quiet_since FROM candidates
           ON CONFLICT (conversation_id) DO NOTHING
           RETURNING conversation_id
         )
         UPDATE conversations c SET reply_due_at = COALESCE(c.reply_due_at, now())
           FROM marked WHERE c.id = marked.conversation_id
         RETURNING c.id`,
        [tenantId, setting.afterHours, room],
      ),
    );
    if (rows.length > 0) this.logger.log(`Tenant ${tenantId}: ${rows.length} conversation(s) due a reminder`);
    return rows.length;
  }

  /**
   * The simulator's reminder: the conversation marked due in demo mode, whatever the store's setting and the clock,
   * so the next turn is the reminder. Null when the agent's message isn't the last one, or the conversation had one.
   */
  async markDueForTest(tenantId: string, conversationId: string): Promise<PendingFollowUp | null> {
    const rows = returnedRows<{ id: string; quiet_since: Date }>(
      await this.dataSource.query(
        `INSERT INTO follow_ups (tenant_id, conversation_id, customer_id, mode, status, quiet_since)
         SELECT c.tenant_id, c.id, c.customer_id, 'demo', 'due', last.created_at
           FROM conversations c
           CROSS JOIN LATERAL (
             SELECT m.role, m.created_at FROM messages m
              WHERE m.conversation_id = c.id AND m.delivery_status IS DISTINCT FROM 'failed'
              ORDER BY m.created_at DESC LIMIT 1) last
          WHERE c.id = $2 AND c.tenant_id = $1 AND last.role = 'assistant'
         ON CONFLICT (conversation_id) DO NOTHING
         RETURNING id, quiet_since`,
        [tenantId, conversationId],
      ),
    );
    return rows[0] ? { id: rows[0].id, status: 'due', quietSince: new Date(rows[0].quiet_since) } : null;
  }

  /**
   * The reminder this conversation's turn is for: one marked due, or, for a rework of its draft (hybrid mode), the one
   * already drafted.
   */
  async pending(tenantId: string, conversationId: string, revising: boolean): Promise<PendingFollowUp | null> {
    const [row]: Array<{ id: string; status: 'due' | 'drafted'; quiet_since: Date }> = await this.dataSource.query(
      `SELECT id, status, quiet_since FROM follow_ups
        WHERE tenant_id = $1 AND conversation_id = $2 AND (status = 'due' OR (status = 'drafted' AND $3::boolean))`,
      [tenantId, conversationId, revising],
    );
    return row ? { id: row.id, status: row.status, quietSince: new Date(row.quiet_since) } : null;
  }

  /**
   * How the reminder's turn ended: `drafted` (held for the team, still open), `sent`, `silent` (the agent saw nothing
   * to remind about), `cancelled` (the turn didn't run), `failed` (nothing was sent). Only an open one changes.
   */
  async settle(
    id: string,
    outcome: { status: Exclude<FollowUpStatus, 'due'>; reason?: string | null; traceId?: string | null; draftId?: string | null },
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE follow_ups
          SET status = $2, reason = $3, trace_id = COALESCE($4, trace_id), draft_id = COALESCE($5, draft_id),
              done_at = CASE WHEN $2 = 'drafted' THEN NULL ELSE now() END
        WHERE id = $1 AND status IN ('due', 'drafted')`,
      [id, outcome.status, outcome.reason ?? null, outcome.traceId ?? null, outcome.draftId ?? null],
    );
  }

  /**
   * The contact wrote: a reminder not yet sent is no longer needed, and one that went out is answered (by contact, so
   * a reply in a newer conversation counts too).
   */
  async contactWrote(tenantId: string, customerId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE follow_ups
          SET status = CASE WHEN status = 'due' THEN 'cancelled' ELSE status END,
              reason = CASE WHEN status = 'due' THEN 'contact_wrote' ELSE reason END,
              done_at = CASE WHEN status = 'due' THEN now() ELSE done_at END,
              answered_at = CASE WHEN status = 'sent' THEN now() ELSE answered_at END
        WHERE tenant_id = $1 AND customer_id = $2 AND (status = 'due' OR (status = 'sent' AND answered_at IS NULL))`,
      [tenantId, customerId],
    );
  }

  /** A manager wrote in the Direct: the conversation is theirs, and a reminder not yet sent is dropped. */
  async managerWrote(tenantId: string, conversationId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE follow_ups SET status = 'cancelled', reason = 'manager', done_at = now()
        WHERE tenant_id = $1 AND conversation_id = $2 AND status = 'due'`,
      [tenantId, conversationId],
    );
  }

  /** A reminder marked due whose turn never ran: closed, so it doesn't wait for a turn that never comes. */
  async closeNotRun(): Promise<void> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE follow_ups SET status = 'cancelled', reason = 'not_run', done_at = now()
          WHERE status = 'due' AND created_at < now() - make_interval(mins => ${NOT_RUN_AFTER_MINUTES})
          RETURNING id`,
      ),
    );
    if (rows.length > 0) this.logger.warn(`Closed ${rows.length} reminder(s) whose turn never ran`);
  }
}

/** «14:05» in the store's timezone (Kyiv when the tenant's is missing or invalid). */
export function clockIn(now: Date, timezone: string | null): string {
  const format = (timeZone: string) =>
    new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  try {
    return format(timezone || 'Europe/Kyiv');
  } catch {
    return format('Europe/Kyiv');
  }
}

/** Within the store's reminder hours: from `from`, before `to`. */
export function withinHours(clock: string, setting: Pick<FollowUpSetting, 'from' | 'to'>): boolean {
  return clock >= setting.from && clock < setting.to;
}
