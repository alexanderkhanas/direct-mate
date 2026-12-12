import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { returnedRows } from '../../common/db';
import type { LeadKind, LeadStatus } from './entities/lead-brief.entity';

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

  /** Apply a change to the conversation's brief, creating it if needed. Writes in every mode, as the order draft does. */
  async update(scope: BriefScope, patch: BriefPatch): Promise<LeadBriefView> {
    return this.dataSource.transaction(async (m) => {
      const id = await this.lockOrCreate(m, scope);
      const next = applyPatch(await this.load(m, id), patch);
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
      return this.load(m, id);
    });
  }

  /** Hand a collecting brief to the team. Safe to repeat: false when it was already submitted (or isn't this store's). */
  async submit(tenantId: string, briefId: string): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE lead_briefs SET status = 'submitted', submitted_at = now(), updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND status = 'collecting'
          RETURNING id`,
        [briefId, tenantId],
      ),
    );
    return rows.length > 0;
  }

  /** Claim the team's card for this brief: true once, so a retried turn never sends it twice. */
  async claimNotify(tenantId: string, briefId: string): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE lead_briefs SET notified_at = now() WHERE id = $1 AND tenant_id = $2 AND notified_at IS NULL RETURNING id`,
        [briefId, tenantId],
      ),
    );
    return rows.length > 0;
  }

  /** Where the team's card went, so later additions edit it (`cardMessages`). */
  async saveCardMessages(tenantId: string, briefId: string, messages: CardMessage[]): Promise<void> {
    if (messages.length === 0) return;
    await this.dataSource.query(`UPDATE lead_briefs SET telegram_messages = $3::jsonb WHERE id = $1 AND tenant_id = $2`, [
      briefId,
      tenantId,
      JSON.stringify(messages),
    ]);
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
