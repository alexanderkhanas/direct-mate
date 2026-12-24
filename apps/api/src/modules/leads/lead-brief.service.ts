import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { returnedRows } from '../../common/db';
import type { LeadChanges } from '../agent/agent.types';
import type { LeadKind, LeadStatus } from './entities/lead-brief.entity';
import { changesBetween, mergeChanges } from './lead-changes';

/** Whose brief: tools and the runner always pass all three, so a brief can't cross stores or conversations. */
export interface BriefScope {
  tenantId: string;
  conversationId: string;
  customerId: string;
}

export interface LeadBriefView {
  id: string;
  conversationId: string;
  kind: LeadKind | null;
  status: LeadStatus;
  services: string[];
  answers: Record<string, string>;
  referral: boolean;
  contact: { telegram: string | null; phone: string | null; name: string | null; instagramOk: boolean };
  preferredCallTime: string | null;
  summary: string | null;
  detailsSent: string[];
  submittedAt: Date | null;
  /** Questions the team said not to ask in this conversation (`update_brief`'s `skip`). */
  skipped?: string[];
}

/** The team's card in one chat (`TelegramService`'s `SentTelegramMessage`). */
export interface CardMessage {
  chatId: string;
  messageId: number;
}

/** A change to a brief: services are added, answers merged, everything else replaced where given. */
export interface BriefPatch {
  kind?: LeadKind;
  services?: string[];
  answers?: Record<string, string>;
  referral?: boolean;
  contact?: { telegram?: string; phone?: string; name?: string; instagramOk?: boolean };
  preferredCallTime?: string;
  summary?: string;
  /** Question keys not to ask in this conversation: added to the ones already skipped. */
  skip?: string[];
}

interface BriefRow {
  id: string;
  conversation_id: string;
  kind: LeadKind | null;
  status: LeadStatus;
  services: string[] | null;
  answers: Record<string, string> | null;
  referral: boolean;
  contact_telegram: string | null;
  contact_phone: string | null;
  contact_name: string | null;
  contact_instagram_ok: boolean;
  preferred_call_time: string | null;
  summary: string | null;
  details_sent: string[] | null;
  submitted_at: Date | null;
  /** Not selected by the leads list, which doesn't need it. */
  skipped?: string[] | null;
}

interface OwedCardRow extends BriefRow {
  tenant_id: string;
  customer_id: string;
  notified_at: Date | null;
  telegram_messages: CardMessage[] | null;
  card_changes: LeadChanges | null;
  card_owed_since: Date;
  token: string;
}

/** What the team is owed for a brief, taken for one try (`claimCard`). */
export interface OwedCard {
  brief: LeadBriefView;
  tenantId: string;
  customerId: string;
  /** The card went out before: only what was added since (`changes`) is owed. */
  posted: boolean;
  messages: CardMessage[];
  changes: LeadChanges | null;
  owedSince: Date;
  token: string;
}

const COLUMNS = `id, conversation_id, kind, status, services, answers, referral, contact_telegram, contact_phone,
  contact_name, contact_instagram_ok, preferred_call_time, summary, details_sent, submitted_at, skipped`;

/** The conversation's brief: its collecting one, else the last one it submitted. */
const CURRENT = `
  SELECT ${COLUMNS} FROM lead_briefs
   WHERE tenant_id = $1 AND conversation_id = $2 AND status IN ('collecting', 'submitted')
   ORDER BY (status = 'collecting') DESC, created_at DESC
   LIMIT 1`;

export function viewOf(row: BriefRow): LeadBriefView {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    kind: row.kind,
    status: row.status,
    services: row.services ?? [],
    answers: row.answers ?? {},
    referral: row.referral,
    contact: {
      telegram: row.contact_telegram,
      phone: row.contact_phone,
      name: row.contact_name,
      instagramOk: row.contact_instagram_ok,
    },
    preferredCallTime: row.preferred_call_time,
    summary: row.summary,
    detailsSent: row.details_sent ?? [],
    submittedAt: row.submitted_at,
    skipped: row.skipped ?? [],
  };
}

/** The brief after a patch: services added (in order, once), answers merged, the rest replaced where given. */
export function applyPatch(brief: LeadBriefView, patch: BriefPatch): LeadBriefView {
  const answers = { ...brief.answers };
  for (const [key, value] of Object.entries(patch.answers ?? {})) {
    if (value.trim()) answers[key] = value.trim();
  }
  const contact = patch.contact ?? {};
  return {
    ...brief,
    kind: patch.kind ?? brief.kind,
    services: [...new Set([...brief.services, ...(patch.services ?? [])])],
    answers,
    referral: patch.referral ?? brief.referral,
    contact: {
      telegram: contact.telegram?.trim() || brief.contact.telegram,
      phone: contact.phone?.trim() || brief.contact.phone,
      name: contact.name?.trim() || brief.contact.name,
      instagramOk: contact.instagramOk ?? brief.contact.instagramOk,
    },
    preferredCallTime: patch.preferredCallTime?.trim() || brief.preferredCallTime,
    summary: patch.summary?.trim() || brief.summary,
    skipped: [...new Set([...(brief.skipped ?? []), ...(patch.skip ?? [])])],
  };
}

/**
 * Lead briefs (`lead_briefs`): the agency agent's record of a contact, which the team receives. Raw SQL, with the
 * order draft's locking pattern: one collecting brief per conversation, created on the first write and locked for
 * every change, so two tool calls in one step can't lose each other's answers.
 */
@Injectable()
export class LeadBriefService {
  constructor(private readonly dataSource: DataSource) {}

  async current(scope: BriefScope): Promise<LeadBriefView | null> {
    const rows: BriefRow[] = await this.dataSource.query(CURRENT, [scope.tenantId, scope.conversationId]);
    return rows[0] ? viewOf(rows[0]) : null;
  }

  /** The contact's latest brief that went to the team from another conversation, within `days`. */
  async earlierSubmitted(scope: BriefScope, days = 30): Promise<LeadBriefView | null> {
    const rows: BriefRow[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM lead_briefs
        WHERE tenant_id = $1 AND customer_id = $2 AND conversation_id <> $3 AND status = 'submitted'
          AND submitted_at > now() - make_interval(days => $4)
        ORDER BY submitted_at DESC
        LIMIT 1`,
      [scope.tenantId, scope.customerId, scope.conversationId, days],
    );
    return rows[0] ? viewOf(rows[0]) : null;
  }

  /**
   * Apply a change to the conversation's brief, creating it if needed. Writes in every mode, as the order draft does.
   * What it adds to a brief the team really has (or is owed: a live turn submitted it) is owed to the team from the
   * same transaction, whatever becomes of the turn.
   */
  async update(scope: BriefScope, patch: BriefPatch): Promise<LeadBriefView> {
    return this.dataSource.transaction(async (m) => {
      const id = await this.lockOrCreate(m, scope);
      const before = await this.load(m, id);
      const next = applyPatch(before, patch);
      await m.query(
        `UPDATE lead_briefs
            SET kind = $2, services = $3, answers = $4::jsonb, referral = $5, contact_telegram = $6, contact_phone = $7,
                contact_name = $8, contact_instagram_ok = $9, preferred_call_time = $10, summary = $11, skipped = $12,
                updated_at = now()
          WHERE id = $1`,
        [
          id,
          next.kind,
          next.services,
          JSON.stringify(next.answers),
          next.referral,
          next.contact.telegram,
          next.contact.phone,
          next.contact.name,
          next.contact.instagramOk,
          next.preferredCallTime,
          next.summary,
          next.skipped ?? [],
        ],
      );
      const after = await this.load(m, id);
      const changes = before.status === 'submitted' ? changesBetween(before, after) : null;
      if (changes) await this.oweAddition(m, id, changes);
      return after;
    });
  }

  /**
   * Hand a collecting brief to the team. Safe to repeat: false when it was already submitted (or isn't this store's).
   * `live`: its card is owed to the team's Telegram from the same statement. Never for a demo brief.
   */
  async submit(tenantId: string, briefId: string, { live }: { live: boolean }): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE lead_briefs
            SET status = 'submitted', submitted_at = now(), updated_at = now(),
                card_due_at = CASE WHEN $3 THEN now() END, card_owed_since = CASE WHEN $3 THEN now() END
          WHERE id = $1 AND tenant_id = $2 AND status = 'collecting'
          RETURNING id`,
        [briefId, tenantId, live],
      ),
    );
    return rows.length > 0;
  }

  // ─── What the team is owed (`LeadCardsService`) ────────────────

  /** The conversation's briefs with something for the team to be sent now. */
  async owedCardsIn(tenantId: string, conversationId: string): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.dataSource.query(
      `SELECT id FROM lead_briefs WHERE tenant_id = $1 AND conversation_id = $2 AND card_due_at <= now()`,
      [tenantId, conversationId],
    );
    return rows.map((r) => r.id);
  }

  /**
   * Every store's, the longest due first. Not a store in learning mode: a draft turn there also writes to the brief,
   * and nothing of learning mode reaches the team.
   */
  async owedCards(limit = 50): Promise<Array<{ id: string; tenantId: string }>> {
    const rows: Array<{ id: string; tenant_id: string }> = await this.dataSource.query(
      `SELECT b.id, b.tenant_id FROM lead_briefs b JOIN store_configs s ON s.tenant_id = b.tenant_id
        WHERE b.card_due_at <= now() AND s.operating_mode <> 'learning'
        ORDER BY b.card_due_at
        LIMIT $1`,
      [limit],
    );
    return rows.map((r) => ({ id: r.id, tenantId: r.tenant_id }));
  }

  /** Stops trying what has been owed for `hours`. `card_owed_since` stays, so a later addition is owed again. */
  async giveUpCards(hours = 48): Promise<string[]> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE lead_briefs SET card_due_at = NULL
          WHERE card_due_at IS NOT NULL AND card_owed_since <= now() - make_interval(hours => $1)
          RETURNING id`,
        [hours],
      ),
    );
    return rows.map((r) => r.id);
  }

  /**
   * One try at what a brief owes: null when nothing is due (sent, or being tried by someone else). The next try is set
   * at once, 5 minutes on (30 after the first hour), so a process that dies in this one doesn't end it.
   */
  async claimCard(briefId: string): Promise<OwedCard | null> {
    const [row] = returnedRows<OwedCardRow>(
      await this.dataSource.query(
        `UPDATE lead_briefs
            SET card_due_at = now() + CASE WHEN card_owed_since < now() - interval '1 hour' THEN interval '30 minutes' ELSE interval '5 minutes' END
          WHERE id = $1 AND status = 'submitted' AND card_due_at <= now()
          RETURNING ${COLUMNS}, tenant_id, customer_id, notified_at, telegram_messages, card_changes, card_owed_since,
                    card_due_at::text AS token`,
        [briefId],
      ),
    );
    if (!row) return null;
    return {
      brief: viewOf(row),
      tenantId: row.tenant_id,
      customerId: row.customer_id,
      posted: row.notified_at !== null,
      messages: Array.isArray(row.telegram_messages) ? row.telegram_messages : [],
      changes: row.card_changes,
      owedSince: row.card_owed_since,
      token: row.token,
    };
  }

  /** The card went out, and where, so later additions edit it. */
  async cardPosted(briefId: string, messages: CardMessage[]): Promise<void> {
    await this.dataSource.query(`UPDATE lead_briefs SET notified_at = now(), telegram_messages = $2::jsonb WHERE id = $1`, [
      briefId,
      JSON.stringify(messages),
    ]);
  }

  /** The try claimed with `token` reached the team: nothing is owed. False when an addition came meanwhile: that is. */
  async cardSettled(briefId: string, token: string): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE lead_briefs SET card_due_at = NULL, card_owed_since = NULL, card_changes = NULL
          WHERE id = $1 AND card_due_at = $2::timestamptz
          RETURNING id`,
        [briefId, token],
      ),
    );
    return rows.length > 0;
  }

  /** The team's card for this brief in each chat; empty for a card sent before they were kept, or never sent. */
  async cardMessages(tenantId: string, briefId: string): Promise<CardMessage[]> {
    const [row]: Array<{ telegram_messages: CardMessage[] | null }> = await this.dataSource.query(
      `SELECT telegram_messages FROM lead_briefs WHERE id = $1 AND tenant_id = $2`,
      [briefId, tenantId],
    );
    return Array.isArray(row?.telegram_messages) ? row.telegram_messages : [];
  }

  /** A service's «що входить» text went out in this conversation: it isn't sent again. */
  async recordDetailsSent(scope: BriefScope, key: string): Promise<void> {
    await this.dataSource.transaction(async (m) => {
      const id = await this.lockOrCreate(m, scope);
      await m.query(
        `UPDATE lead_briefs SET details_sent = array_append(details_sent, $2), updated_at = now()
          WHERE id = $1 AND NOT ($2 = ANY(details_sent))`,
        [id, key],
      );
    });
  }

  /**
   * The contact wrote again, in a new conversation, after a brief of theirs went to the team (before `before`, the
   * turn's start): claim the «Лід написав знову» ping for this conversation. Returns the brief once per conversation,
   * else null. In the conversation the brief came from the team hears additions instead (`lead_update`).
   */
  async claimFollowUp(scope: BriefScope, before: Date): Promise<LeadBriefView | null> {
    const rows = returnedRows<BriefRow>(
      await this.dataSource.query(
        `UPDATE lead_briefs SET followup_conversation_id = $3, followup_notified_at = now()
          WHERE id = (
                  SELECT id FROM lead_briefs
                   WHERE tenant_id = $1 AND customer_id = $2 AND status = 'submitted' AND submitted_at < $4
                   ORDER BY submitted_at DESC
                   LIMIT 1)
            AND followup_conversation_id IS DISTINCT FROM $3
            AND conversation_id IS DISTINCT FROM $3
          RETURNING ${COLUMNS}`,
        [scope.tenantId, scope.customerId, scope.conversationId, before],
      ),
    );
    return rows[0] ? viewOf(rows[0]) : null;
  }

  /** A brief by id, within the store. */
  async byId(tenantId: string, briefId: string): Promise<LeadBriefView | null> {
    const rows: BriefRow[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM lead_briefs WHERE id = $1 AND tenant_id = $2`,
      [briefId, tenantId],
    );
    return rows[0] ? viewOf(rows[0]) : null;
  }

  // ─── internals ─────────────────────────────────────────────────

  /**
   * An addition to a submitted brief (its row is locked). Only one that went to a real team: its card was posted, or is
   * still owed. A brief the simulator or a demo submitted has neither.
   */
  private async oweAddition(m: EntityManager, id: string, changes: LeadChanges): Promise<void> {
    const [row]: Array<{ card_changes: LeadChanges | null }> = await m.query(
      `SELECT card_changes FROM lead_briefs WHERE id = $1 AND (notified_at IS NOT NULL OR card_owed_since IS NOT NULL)`,
      [id],
    );
    if (!row) return;
    await m.query(
      `UPDATE lead_briefs
          SET card_changes = $2::jsonb, card_due_at = now(),
              card_owed_since = CASE WHEN card_due_at IS NULL THEN now() ELSE COALESCE(card_owed_since, now()) END
        WHERE id = $1`,
      [id, JSON.stringify(mergeChanges(row.card_changes ? [row.card_changes, changes] : [changes]))],
    );
  }

  private async load(m: EntityManager, id: string): Promise<LeadBriefView> {
    const rows: BriefRow[] = await m.query(`SELECT ${COLUMNS} FROM lead_briefs WHERE id = $1`, [id]);
    return viewOf(rows[0]);
  }

  /**
   * The conversation's brief, locked: the collecting one, else the last submitted one (a lead who writes again adds
   * to it). None yet: a new collecting brief, carrying the contact from the customer's latest brief.
   */
  private async lockOrCreate(m: EntityManager, scope: BriefScope): Promise<string> {
    const select = () =>
      m.query(
        `SELECT id FROM lead_briefs
          WHERE tenant_id = $1 AND conversation_id = $2 AND status IN ('collecting', 'submitted')
          ORDER BY (status = 'collecting') DESC, created_at DESC
          LIMIT 1
          FOR UPDATE`,
        [scope.tenantId, scope.conversationId],
      ) as Promise<Array<{ id: string }>>;

    const found = await select();
    if (found.length > 0) return found[0].id;

    const [earlier]: Array<{
      contact_telegram: string | null;
      contact_phone: string | null;
      contact_name: string | null;
      contact_instagram_ok: boolean;
    }> = await m.query(
      `SELECT contact_telegram, contact_phone, contact_name, contact_instagram_ok FROM lead_briefs
        WHERE tenant_id = $1 AND customer_id = $2
        ORDER BY created_at DESC
        LIMIT 1`,
      [scope.tenantId, scope.customerId],
    );
    const inserted: Array<{ id: string }> = await m.query(
      `INSERT INTO lead_briefs (tenant_id, conversation_id, customer_id, contact_telegram, contact_phone, contact_name,
                                contact_instagram_ok)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (conversation_id) WHERE status = 'collecting' DO NOTHING
       RETURNING id`,
      [
        scope.tenantId,
        scope.conversationId,
        scope.customerId,
        earlier?.contact_telegram ?? null,
        earlier?.contact_phone ?? null,
        earlier?.contact_name ?? null,
        earlier?.contact_instagram_ok ?? false,
      ],
    );
    if (inserted.length > 0) return inserted[0].id;

    // A concurrent transaction created it between our select and insert.
    const raced = await select();
    return raced[0].id;
  }
}
