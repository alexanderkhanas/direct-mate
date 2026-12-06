import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { returnedRows } from '../../common/db';
import { usernameKey } from '../conversations/engagement/engagement-rules';
import type { GraphMessage } from '../onboarding/history/graph-history.client';
import {
  BACKGROUND_KINDS,
  type AgencyNotes,
  type BackgroundKind,
  type BackgroundSource,
  type BackgroundStage,
  type ContactBackgroundView,
  type LastFrom,
  type WaitingOn,
} from './background-kinds';
import { ThreadReader, READER_TIMEOUT_MS } from './thread-reader';
import { cleanReading, threadText } from './thread-text';

/** The owner's list stops here. */
export const MAX_LISTED_BACKGROUNDS = 500;

/** One earlier conversation to read and keep the conclusions of. */
export interface SummariseInput {
  tenantId: string;
  channel: string;
  /** The contact's Instagram id (`customers.external_user_id`). */
  externalUserId: string;
  username: string | null;
  /** The store's Instagram account: its messages are the agency's. */
  accountId: string;
  /** The contact's usernames and names, to redact. */
  names: string[];
  messages: GraphMessage[];
  /** Meta's `updated_time` of the conversation. */
  threadUpdatedAt: string | null;
  source: BackgroundSource;
  timezone: string;
  agency: { name: string; services: string[] };
  timeoutMs?: number;
  /** Also keep the agency's notes for the settings draft (the batch, stage 5a step 2). */
  notes?: boolean;
}

/** One conversation's notes, for the draft: newest conversation first. */
export interface DraftNotes {
  kind: BackgroundKind;
  lastMessageAt: Date | null;
  notes: AgencyNotes;
}

export type SummariseOutcome =
  /** Kept (`kind` says what it was). */
  | { status: 'saved'; id: string; kind: BackgroundKind }
  /** The contact never wrote a word: kept as `no_words`, no model call. */
  | { status: 'no_words'; id: string }
  /** No messages at all: nothing kept. */
  | { status: 'empty' }
  /** The owner forgot this contact: nothing kept or read. */
  | { status: 'hidden' }
  /** The model failed: nothing kept, so a later read tries again. */
  | { status: 'failed'; error: string };

export interface BackgroundListRow extends ContactBackgroundView {
  /** The contact as we hold them, when they wrote since the store connected; null otherwise. */
  customerId: string | null;
  conversationId: string | null;
  /** The username is on the store's never-answer list (matched as the rules match it). */
  neverAnswer: boolean;
}

export interface BackgroundList {
  rows: BackgroundListRow[];
  counts: {
    total: number;
    byKind: Partial<Record<BackgroundKind, number>>;
    /** It was the agency's move when it ended (`waiting_on`): the contact was waiting for an answer. */
    awaiting: number;
    /** Rows whose contact we already hold (`customers`): a check that the ids match. */
    matched: number;
    forgotten: number;
  };
}

interface Row {
  id: string;
  external_user_id: string;
  username: string | null;
  kind: BackgroundKind;
  stage: BackgroundStage | null;
  waiting_on: WaitingOn | null;
  last_from: LastFrom | null;
  summary: string | null;
  agreed: string[] | null;
  open_items: string[] | null;
  last_message_at: Date | null;
  read_at: Date;
  source: BackgroundSource;
  messages_read: number;
}

const COLUMNS = `b.id, b.external_user_id, b.username, b.kind, b.stage, b.waiting_on, b.last_from, b.summary, b.agreed,
  b.open_items, b.last_message_at, b.read_at, b.source, b.messages_read`;

function viewOf(row: Row): ContactBackgroundView {
  return {
    id: row.id,
    externalUserId: row.external_user_id,
    username: row.username,
    kind: row.kind,
    stage: row.stage,
    waitingOn: row.waiting_on,
    lastFrom: row.last_from,
    summary: row.summary,
    agreed: Array.isArray(row.agreed) ? row.agreed : [],
    open: Array.isArray(row.open_items) ? row.open_items : [],
    lastMessageAt: row.last_message_at ? new Date(row.last_message_at) : null,
    readAt: new Date(row.read_at),
    source: row.source,
    messagesRead: row.messages_read,
  };
}

/**
 * What happened in a contact's Instagram conversation with an agency store before its agent joined (stage 5a,
 * docs/agency-agent): read once, by the setup's history import for the store's newest conversations
 * (`HistoryImportService`) or when the contact first writes (`FirstContactReader`), and kept as conclusions only: who
 * they looked like, how far it went, a summary, what was settled and what was left open, personal data removed. The
 * engagement screen and the agent read it (`forContact`); the owner reviews and forgets rows in Settings.
 */
@Injectable()
export class ContactBackgroundsService {
  private readonly logger = new Logger(ContactBackgroundsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly reader: ThreadReader,
  ) {}

  /** The row for a contact, forgotten or not: what a read checks before reading again. */
  async existing(
    tenantId: string,
    channel: string,
    externalUserId: string,
  ): Promise<{ id: string; hidden: boolean; readAt: Date; threadUpdatedAt: Date | null } | null> {
    const [row]: Array<{ id: string; hidden_at: Date | null; read_at: Date; thread_updated_at: Date | null }> = await this.dataSource.query(
      `SELECT id, hidden_at, read_at, thread_updated_at FROM contact_backgrounds
        WHERE tenant_id = $1 AND channel = $2 AND external_user_id = $3`,
      [tenantId, channel, externalUserId],
    );
    if (!row) return null;
    return {
      id: row.id,
      hidden: !!row.hidden_at,
      readAt: new Date(row.read_at),
      threadUpdatedAt: row.thread_updated_at ? new Date(row.thread_updated_at) : null,
    };
  }

  /**
   * Reads one earlier conversation and keeps the conclusions (never the messages). A contact who never wrote a word
   * is kept as `no_words` without a model call. A forgotten contact is left alone. Never throws: a failure is an
   * outcome, and nothing is kept, so a later read tries again.
   */
  async summarise(input: SummariseInput): Promise<SummariseOutcome> {
    try {
      const thread = threadText({ messages: input.messages, accountId: input.accountId, names: input.names, timezone: input.timezone });
      if (thread.count === 0) return { status: 'empty' };
      if (!thread.contactHasWords) {
        const id = await this.save(input, thread, null, {
          kind: 'no_words',
          stage: null,
          waitingOn: null,
          summary: null,
          agreed: [],
          open: [],
          agencyNotes: null,
        });
        return id ? { status: 'no_words', id } : { status: 'hidden' };
      }
      const read = await this.reader.read(
        { agencyName: input.agency.name, services: input.agency.services, thread: thread.text },
        { timeoutMs: input.timeoutMs ?? READER_TIMEOUT_MS, notes: input.notes },
      );
      if (!read.reading) return { status: 'failed', error: read.error ?? 'no_reading' };
      const clean = cleanReading(read.reading, input.names);
      const id = await this.save(input, thread, read.model, clean);
      return id ? { status: 'saved', id, kind: clean.kind } : { status: 'hidden' };
    } catch (err) {
      const message = (err as Error).message ?? String(err);
      this.logger.warn(`Keeping what an earlier conversation showed failed for tenant ${input.tenantId}: ${message}`);
      return { status: 'failed', error: message.slice(0, 200) };
    }
  }

  /**
   * A contact's background as the screen and the agent read it: not forgotten, and something to say (not `no_words`).
   * Matched through the contact's Instagram id, so the owner's test chat (channel `test`) never has one.
   */
  async forContact(tenantId: string, customerId: string): Promise<ContactBackgroundView | null> {
    const [row]: Row[] = await this.dataSource.query(
      `SELECT ${COLUMNS}
         FROM contact_backgrounds b
         JOIN customers cu ON cu.tenant_id = b.tenant_id AND cu.channel = b.channel AND cu.external_user_id = b.external_user_id
        WHERE cu.id = $1 AND cu.tenant_id = $2 AND b.hidden_at IS NULL AND b.kind <> 'no_words'`,
      [customerId, tenantId],
    );
    return row ? viewOf(row) : null;
  }

  /** The store's backgrounds for the owner's review, newest conversation first, with counts. */
  async list(tenantId: string): Promise<BackgroundList> {
    const rows: Array<Row & { customer_id: string | null; conversation_id: string | null }> = await this.dataSource.query(
      `SELECT ${COLUMNS.replace('b.username', 'COALESCE(b.username, cu.username) AS username')},
              cu.id AS customer_id,
              (SELECT c.id FROM conversations c
                WHERE c.customer_id = cu.id AND c.tenant_id = b.tenant_id
                ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC
                LIMIT 1) AS conversation_id
         FROM contact_backgrounds b
         LEFT JOIN customers cu ON cu.tenant_id = b.tenant_id AND cu.channel = b.channel AND cu.external_user_id = b.external_user_id
        WHERE b.tenant_id = $1 AND b.hidden_at IS NULL
        ORDER BY b.last_message_at DESC NULLS LAST, b.read_at DESC
        LIMIT $2`,
      [tenantId, MAX_LISTED_BACKGROUNDS],
    );
    const counted: Array<{ kind: BackgroundKind; waiting_on: WaitingOn | null; matched: boolean; hidden: boolean; n: number }> =
      await this.dataSource.query(
        `SELECT b.kind, b.waiting_on, (cu.id IS NOT NULL) AS matched, (b.hidden_at IS NOT NULL) AS hidden, count(*)::int AS n
           FROM contact_backgrounds b
           LEFT JOIN customers cu ON cu.tenant_id = b.tenant_id AND cu.channel = b.channel AND cu.external_user_id = b.external_user_id
          WHERE b.tenant_id = $1
          GROUP BY 1, 2, 3, 4`,
        [tenantId],
      );
    const counts: BackgroundList['counts'] = { total: 0, byKind: {}, awaiting: 0, matched: 0, forgotten: 0 };
    for (const c of counted) {
      if (c.hidden) {
        counts.forgotten += c.n;
        continue;
      }
      counts.total += c.n;
      counts.byKind[c.kind] = (counts.byKind[c.kind] ?? 0) + c.n;
      if (c.waiting_on === 'agency') counts.awaiting += c.n;
      if (c.matched) counts.matched += c.n;
    }
    const [store]: Array<{ names: unknown }> = await this.dataSource.query(
      `SELECT flow_config->'agency'->'engagement'->'neverAnswer' AS names FROM store_configs WHERE tenant_id = $1`,
      [tenantId],
    );
    const listed = new Set(
      (Array.isArray(store?.names) ? store.names : []).filter((n): n is string => typeof n === 'string').map(usernameKey).filter(Boolean),
    );
    return {
      rows: rows.map((r) => ({
        ...viewOf(r),
        customerId: r.customer_id,
        conversationId: r.conversation_id,
        neverAnswer: !!r.username && listed.has(usernameKey(r.username)),
      })),
      counts,
    };
  }

  /**
   * «Забути»: the row loses its text and username, the agent is told nothing about the contact, and neither read
   * fills it again (the row stays, keyed by the contact's id, so the batch knows to skip them).
   */
  async forget(tenantId: string, id: string): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE contact_backgrounds
            SET hidden_at = now(), username = NULL, summary = NULL, agreed = '[]'::jsonb, open_items = '[]'::jsonb,
                stage = NULL, waiting_on = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND hidden_at IS NULL
          RETURNING id`,
        [id, tenantId],
      ),
    );
    return rows.length > 0;
  }

  /** Every conversation's notes for the settings draft (stage 5a step 2): not forgotten, newest first, at most 300. */
  async notesForDraft(tenantId: string): Promise<DraftNotes[]> {
    const rows: Array<{ kind: BackgroundKind; last_message_at: Date | null; agency_notes: AgencyNotes }> = await this.dataSource.query(
      `SELECT kind, last_message_at, agency_notes FROM contact_backgrounds
        WHERE tenant_id = $1 AND hidden_at IS NULL AND agency_notes IS NOT NULL
        ORDER BY last_message_at DESC NULLS LAST
        LIMIT 300`,
      [tenantId],
    );
    return rows.map((r) => ({ kind: r.kind, lastMessageAt: r.last_message_at ? new Date(r.last_message_at) : null, notes: r.agency_notes }));
  }

  /** The read permission was withdrawn: everything drawn from the store's Direct goes, and contacts may be checked again. */
  async clearAll(tenantId: string): Promise<void> {
    await this.dataSource.query(`DELETE FROM contact_backgrounds WHERE tenant_id = $1`, [tenantId]);
    await this.dataSource.query(
      `UPDATE customers SET background_checked_at = NULL WHERE tenant_id = $1 AND background_checked_at IS NOT NULL`,
      [tenantId],
    );
  }

  /** Upserts the row unless the owner forgot it; returns its id, or null when it was forgotten. */
  private async save(
    input: SummariseInput,
    thread: ReturnType<typeof threadText>,
    model: string | null,
    reading: ReturnType<typeof cleanReading>,
  ): Promise<string | null> {
    if (!(BACKGROUND_KINDS as readonly string[]).includes(reading.kind)) throw new Error(`Unknown kind ${reading.kind}`);
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `INSERT INTO contact_backgrounds
           (tenant_id, channel, external_user_id, username, kind, stage, waiting_on, last_from, summary, agreed, open_items,
            last_message_at, thread_updated_at, messages_read, source, model, agency_notes, read_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13, $14, $15, $16, $17::jsonb, now())
         ON CONFLICT (tenant_id, channel, external_user_id) DO UPDATE SET
           username = COALESCE(EXCLUDED.username, contact_backgrounds.username),
           kind = EXCLUDED.kind, stage = EXCLUDED.stage, waiting_on = EXCLUDED.waiting_on, last_from = EXCLUDED.last_from,
           summary = EXCLUDED.summary, agreed = EXCLUDED.agreed, open_items = EXCLUDED.open_items,
           last_message_at = EXCLUDED.last_message_at, thread_updated_at = EXCLUDED.thread_updated_at,
           messages_read = EXCLUDED.messages_read, source = EXCLUDED.source, model = EXCLUDED.model,
           agency_notes = COALESCE(EXCLUDED.agency_notes, CASE WHEN EXCLUDED.source = 'first_contact' THEN contact_backgrounds.agency_notes END),
           read_at = now(), updated_at = now()
         WHERE contact_backgrounds.hidden_at IS NULL
         RETURNING id`,
        [
          input.tenantId,
          input.channel,
          input.externalUserId,
          input.username,
          reading.kind,
          reading.stage,
          reading.waitingOn,
          thread.lastFrom,
          reading.summary,
          JSON.stringify(reading.agreed),
          JSON.stringify(reading.open),
          thread.lastMessageAt,
          input.threadUpdatedAt,
          thread.count,
          input.source,
          model,
          reading.agencyNotes ? JSON.stringify(reading.agencyNotes) : null,
        ],
      ),
    );
    return rows[0]?.id ?? null;
  }
}
