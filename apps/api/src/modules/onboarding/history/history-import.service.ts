import { randomUUID } from 'crypto';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { generateText, Output } from 'ai';
import { z } from 'zod';
import { returnedRows } from '../../../common/db';
import { GRAPH_BUDGET_KEY } from '../../../common/meta-graph';
import { AgentModelFactory } from '../../agent/model.factory';
import { profileRunner } from '../../agent/profiles/agent-profile';
import { LABEL_ONLY } from '../../contact-backgrounds/background-kinds';
import { ContactBackgroundsService } from '../../contact-backgrounds/contact-backgrounds.service';
import {
  cleanDraft,
  DRAFT_INSTRUCTIONS,
  draftSchema,
  hasDraftItem,
  notesText,
  type AgencySettingsDraft,
  type DraftPart,
} from '../../contact-backgrounds/settings-draft';
import {
  GraphHistoryClient,
  GraphRequestError,
  RateLimitedError,
  type GraphConversation,
  type GraphMessage,
  type InstagramAccount,
} from './graph-history.client';
import { pauseGraphReads, recordGraphUsage, USAGE_CEILING } from './graph-budget';
import { AGENCY_LIMITS, historyLimits, type HistoryLimits } from './history-limits';
import { hasPersonalData, redact, redactCustomer } from './redact';
import type {
  HistoryBackgroundStats,
  HistoryExample,
  HistoryFact,
  HistoryFactSection,
  HistoryImport,
  HistoryImportView,
} from './history-import.types';

/**
 * Read until the store's number of conversations (`history-limits.ts`) have a
 * reply from the shop, or this many times that number have been read.
 */
const READ_FACTOR = 2;
/** Fewer replies by a person than this is too little to learn from. */
const MIN_HUMAN_REPLIES = 5;
/** Meta's budget is hourly, and calls made while blocked push recovery further out. */
const RETRY_MS = 60 * 60 * 1000;
/** Runs that may end in an error (network, 5xx, the model, a restart) before the import is `failed`. */
const MAX_ATTEMPTS = 4;
/** The wait before retrying after an error: 5, 15, 45 minutes. */
const BACKOFF_MS = (attempt: number) => 5 * 60 * 1000 * 3 ** (attempt - 1);
/** A `running` import silent this long (no heartbeat) was cut off by a restart. */
const STALE_RUNNING_MINUTES = 10;
/** Conversations whose messages call fails for another reason are skipped, up to this many. */
const SKIPPABLE_ERRORS = 3;
/**
 * What the analysis reads, newest conversations first (~40k tokens, about
 * $0.04 once per store). Past it, the remaining exchanges are left out.
 */
const INPUT_MAX_CHARS = 120_000;
const MESSAGE_MAX_CHARS = 600;
const ANALYSIS_TIMEOUT_MS = 120_000;
/** Meta allows 2 calls a second per Instagram account. */
const CALL_GAP_MS = 500;
/** What the agent reads of `manager_examples` (store-settings.service.ts, MAX_MANAGER_EXAMPLES). */
const AGENT_EXAMPLES = 8;
/** Tags the examples this import adds, so applying again replaces them and leaves the owner's own. */
export const HISTORY_EXAMPLE_TAG = 'instagram-history';
/** `app_state` row holding the app-wide pause on Meta's message-read budget. */
export const BUDGET_KEY = GRAPH_BUDGET_KEY;
/** Advisory lock taken around a claim, so two processes can't each claim a store. Any app-unique number. */
export const CLAIM_LOCK = 7_301_942;

const FACT_SECTIONS = ['delivery', 'payment', 'returns', 'contacts', 'hours'] as const satisfies readonly HistoryFactSection[];

/** A price in an example would go stale; the agent must take prices from the catalog. */
const PRICE = /\d[\d\s]*(?:грн|₴|uah|гривень|гривні)/iu;

const ANALYSIS_INSTRUCTIONS = `You study a small Ukrainian Instagram shop's past direct-message chats, to set up the AI sales assistant that will answer its customers. Each exchange is what a customer wrote and the reply a person at the shop wrote. Personal data was replaced with tokens such as [телефон], [ім'я], [номер], and a customer message that only gave delivery details is «[дані для доставки]».

Rules:
- Use only what the chats show. Never invent anything. Prefer what the shop repeats across conversations over a one-off.
- Write everything in Ukrainian.
- tone: one short paragraph (2–4 sentences) on how the shop writes, as guidance for the assistant, about the shop as «ми»: «ви» or «ти», how it greets and thanks, emoji (which, how often), message length, warmth, typical phrases.
- traits: 3–6 chips of 1–3 words each, e.g. «на «ви»», «коротко», «з емодзі», «тепло».
- examples: up to 8 typical exchanges that show the shop's manner (greeting, delivery, payment, sizing advice, thanks). Clean them lightly (typos, unrelated parts), keep the shop's wording and emoji. Leave out any exchange that names a price, stock, which sizes are in stock, an order or parcel number, a person's name, or a token in square brackets: those change or are private. Prefer replies that would still be right for another customer.
- facts: up to 20 of the shop's terms as managers told them to customers, each one plain sentence with its section: delivery (carriers, how fast orders ship, who pays, a free-delivery threshold), payment (ways to pay, prepayment), returns (exchange and return terms), contacts (other ways to reach the shop, a physical shop), hours (when managers answer). count = how many different conversations said it. Leave out product prices, personal data, and anything said once that the shop contradicts elsewhere.`;

const analysisSchema = z.object({
  tone: z.string(),
  traits: z.array(z.string()),
  examples: z.array(z.object({ customer: z.string(), manager: z.string() })),
  facts: z.array(z.object({ section: z.enum(FACT_SECTIONS), text: z.string(), count: z.number() })),
});

export type HistoryAnalysis = Pick<HistoryImport, 'tone' | 'traits' | 'examples' | 'facts'>;

/** A customer's message(s) and the reply a person at the shop wrote right after. */
export interface Exchange {
  customer: string;
  manager: string;
}

interface ReadThread {
  /** The customer's username and name, to redact. */
  names: string[];
  messages: GraphMessage[];
}

interface ReadResult {
  threads: ReadThread[];
  read: number;
  messages: number;
  /** `budget`: usage reached the ceiling; `limited`: Meta refused (code 4). Either pauses the whole app. */
  stop: 'done' | 'budget' | 'limited';
}

/** The run lost its claim: consent was withdrawn, or the import was reset. Nothing more is read or written. */
class RunStopped extends Error {}

/** What a run needs to know of the store. */
interface StoreFacts {
  name: string;
  timezone: string;
  profile: string | null;
  /** `flow_config.historyImport`, unparsed. */
  limits: unknown;
  /** The agency's service titles and other names, for the reader (stage 5a). */
  services: string[];
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The exchanges in one conversation where a person at the shop replied: each
 * human reply (consecutive messages joined) with the customer's message(s)
 * right before it. A shop message is human when it predates the DirectMate
 * connection, or when it is one the store's manager typed (`managerMids`, the
 * echoes saved as `manager` messages). Anything else from the shop after the
 * connection is taken for the bot's, and closes the customer's turn without an
 * exchange. `clean` redacts each message before it's joined.
 */
export function humanExchanges(
  messages: readonly GraphMessage[],
  accountId: string,
  connectedAt: Date,
  managerMids: ReadonlySet<string>,
  clean: { customer?: (text: string) => string; manager?: (text: string) => string } = {},
): Exchange[] {
  const ordered = [...messages].sort((a, b) => Date.parse(a.created_time) - Date.parse(b.created_time));
  const out: Exchange[] = [];
  let asked: string[] = [];
  let reply: string[] = [];
  const close = () => {
    if (asked.length > 0 && reply.length > 0) {
      out.push({ customer: clip(asked.join('\n'), MESSAGE_MAX_CHARS), manager: clip(reply.join('\n'), MESSAGE_MAX_CHARS) });
    }
    asked = [];
    reply = [];
  };

  for (const message of ordered) {
    const raw = message.message?.trim();
    if (message.from?.id !== accountId) {
      if (reply.length > 0) close();
      const text = raw && (clean.customer ? clean.customer(raw) : raw);
      // Several delivery-detail messages in a row become one token.
      if (text && asked[asked.length - 1] !== text) asked.push(text);
      continue;
    }
    const byPerson = Date.parse(message.created_time) < connectedAt.getTime() || managerMids.has(message.id);
    if (!byPerson) {
      close();
      continue;
    }
    // A message the shop starts with (no question before it) isn't a reply.
    if (raw && asked.length > 0) reply.push(clean.manager ? clean.manager(raw) : raw);
  }
  close();
  return out;
}

/** The customer's side of a conversation: usernames and names to redact. */
function customerNames(conversation: GraphConversation, messages: readonly GraphMessage[], accountId: string): string[] {
  const names = new Set<string>();
  for (const p of conversation.participants?.data ?? []) {
    if (p.id === accountId) continue;
    if (p.username) names.add(p.username);
    if (p.name) names.add(p.name);
  }
  for (const m of messages) if (m.from && m.from.id !== accountId && m.from.username) names.add(m.from.username);
  return [...names];
}

/** Worth trying again later: no answer, Meta's side failing, a timeout, the model, the database. A 4xx from Graph is not. */
function isTransient(err: unknown): boolean {
  if (err instanceof GraphRequestError) return err.status === 0 || err.status >= 500;
  return true;
}

/**
 * The Instagram history import: reads a store's recent DMs once, at setup,
 * and keeps only what was learned from them (tone, traits, example replies,
 * the shop's terms) in `tenant_onboarding.history_import`. Raw messages,
 * usernames and the token are never stored.
 *
 * Meta's message-read budget is per app, so this is one queue for the whole
 * app: a cron claims the oldest waiting store and runs it alone, pacing by
 * the `x-app-usage` header. A code 4 or a reading at the ceiling pauses every
 * store's reads for an hour (`app_state`), because calls made while blocked
 * keep the block going (docs/v2-agent/ig-conversation-history.md).
 */
@Injectable()
export class HistoryImportService {
  private readonly logger = new Logger(HistoryImportService.name);
  private busy = false;
  /** Pause between Graph calls; tests set it to 0. */
  callGapMs = CALL_GAP_MS;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly graph: GraphHistoryClient,
    private readonly models: AgentModelFactory,
    private readonly config: ConfigService,
    /** An agency store's backgrounds (stage 5a); absent in the shop's tests. */
    private readonly backgrounds?: ContactBackgroundsService,
  ) {}

  async get(tenantId: string): Promise<HistoryImportView> {
    const [row]: Array<{ history_import: HistoryImport | null; instagram: boolean }> = await this.dataSource.query(
      `SELECT o.history_import,
              EXISTS (SELECT 1 FROM connections c
                       WHERE c.tenant_id = t.id AND c.type = 'instagram' AND c.status = 'connected') AS instagram
         FROM tenants t
         LEFT JOIN tenant_onboarding o ON o.tenant_id = t.id
        WHERE t.id = $1`,
      [tenantId],
    );
    return { instagramConnected: !!row?.instagram, import: row?.history_import ?? null };
  }

  /**
   * The Instagram step's switch. Turning it off stops everything, in any
   * state: a waiting or running import is called off (a running one stops at
   * its next check) and what was learned is deleted.
   */
  async setConsent(tenantId: string, read: boolean): Promise<HistoryImportView> {
    await this.dataSource.query(
      `INSERT INTO tenant_onboarding (tenant_id, completed_at, history_import)
       SELECT $1, CASE WHEN (SELECT operating_mode FROM store_configs WHERE tenant_id = $1) IN ('active', 'hybrid') THEN now() END,
              jsonb_build_object('consent', $2::boolean, 'status', 'idle')
       ON CONFLICT (tenant_id) DO UPDATE SET
         history_import = CASE
           WHEN $2::boolean
             THEN coalesce(tenant_onboarding.history_import, jsonb_build_object('status', 'idle')) || jsonb_build_object('consent', true)
           ELSE (coalesce(tenant_onboarding.history_import, '{}'::jsonb)
                  - ARRAY['tone', 'traits', 'examples', 'facts', 'stats', 'backgrounds', 'agency', 'analyzedAt', 'retryAfter', 'error',
                          'runId', 'startedAt', 'queuedAt', 'toppedUp', 'attempts'])
                || jsonb_build_object('consent', false, 'status', 'idle')
         END,
         updated_at = now()`,
      [tenantId, read],
    );
    // Everything drawn from the Direct goes with the permission, an agency's backgrounds too (stage 5a).
    if (!read) await this.backgrounds?.clearAll(tenantId);
    return this.get(tenantId);
  }

  /**
   * Queue the import. Idempotent: an import already waiting, running or
   * finished is left as it is; one that failed is queued again.
   */
  async request(tenantId: string): Promise<HistoryImportView> {
    const view = await this.get(tenantId);
    if (!view.instagramConnected) {
      throw new BadRequestException({ message: 'Connect Instagram first', details: { reason: 'instagram_not_connected' } });
    }
    if (!view.import?.consent) {
      throw new BadRequestException({ message: 'The owner has not agreed to have chats read', details: { reason: 'no_consent' } });
    }
    await this.dataSource.query(
      `UPDATE tenant_onboarding
          SET history_import = history_import || jsonb_build_object(
                'status', 'queued', 'queuedAt', now(), 'startedAt', null, 'retryAfter', null, 'runId', null,
                'toppedUp', false, 'attempts', 0, 'error', null),
              updated_at = now()
        WHERE tenant_id = $1
          AND history_import->>'consent' = 'true'
          AND coalesce(history_import->>'status', 'idle') IN ('idle', 'failed')`,
      [tenantId],
    );
    return this.get(tenantId);
  }

  /**
   * «Прочитати ще раз» for an agency store (stage 5a): a finished, empty or failed import is queued again, and the run
   * reads every conversation again (forgotten ones excepted), so a better reader reaches the old summaries and the
   * usernames the personal-data scrub cleared come back. One already waiting or running is left as it is. A shop
   * store's tone and terms are read once, at setup: refused.
   */
  async refresh(tenantId: string): Promise<HistoryImportView> {
    const view = await this.get(tenantId);
    if (!view.instagramConnected) {
      throw new BadRequestException({ message: 'Connect Instagram first', details: { reason: 'instagram_not_connected' } });
    }
    if (!view.import?.consent) {
      throw new BadRequestException({ message: 'The owner has not agreed to have chats read', details: { reason: 'no_consent' } });
    }
    const [store]: Array<{ profile: string | null }> = await this.dataSource.query(
      `SELECT agent_profile AS profile FROM store_configs WHERE tenant_id = $1`,
      [tenantId],
    );
    if (!profileRunner(store?.profile)?.contactBackgrounds) {
      throw new BadRequestException({ message: 'Only an agency store reads its Direct again', details: { reason: 'not_agency' } });
    }
    await this.dataSource.query(
      `UPDATE tenant_onboarding
          SET history_import = history_import || jsonb_build_object(
                'status', 'queued', 'queuedAt', now(), 'startedAt', null, 'retryAfter', null, 'runId', null,
                'toppedUp', false, 'attempts', 0, 'error', null),
              updated_at = now()
        WHERE tenant_id = $1
          AND history_import->>'consent' = 'true'
          AND coalesce(history_import->>'status', 'idle') IN ('idle', 'done', 'empty', 'failed')`,
      [tenantId],
    );
    return this.get(tenantId);
  }

  /**
   * «Почати з нуля» for an agency store (`POST /onboarding/history/reset`, a superadmin only): what the read
   * of its Direct kept goes, as if it had never run: every background (forgotten ones too), the settings draft and the
   * read's counts, and each contact's «checked» mark, so a first message reads again. The read permission, the settings
   * and notes, conversations and leads stay. Refused while a read runs (it would keep writing); a read that only waits
   * is called off. «Прочитати Direct» then reads from scratch.
   */
  async reset(tenantId: string): Promise<HistoryImportView> {
    const [store]: Array<{ profile: string | null; status: string | null }> = await this.dataSource.query(
      `SELECT sc.agent_profile AS profile, o.history_import->>'status' AS status
         FROM store_configs sc LEFT JOIN tenant_onboarding o ON o.tenant_id = sc.tenant_id
        WHERE sc.tenant_id = $1`,
      [tenantId],
    );
    if (!profileRunner(store?.profile)?.contactBackgrounds || !this.backgrounds) {
      throw new BadRequestException({ message: 'Only an agency store has a read of its Direct to reset', details: { reason: 'not_agency' } });
    }
    const reading = () => new BadRequestException({ message: 'The Direct is being read: wait until it finishes', details: { reason: 'reading' } });
    if (store.status === 'running') throw reading();
    const reset = returnedRows<{ tenant_id: string }>(
      await this.dataSource.query(
        `UPDATE tenant_onboarding
            SET history_import = (history_import - 'backgrounds' - 'agency' - 'runId' - 'retryAfter' - 'startedAt' - 'queuedAt'
                                  - 'attempts' - 'toppedUp' - 'error') || jsonb_build_object('status', 'idle'),
                updated_at = now()
          WHERE tenant_id = $1 AND history_import IS NOT NULL AND coalesce(history_import->>'status', 'idle') <> 'running'
          RETURNING tenant_id`,
        [tenantId],
      ),
    );
    // Claimed by the queue in between: leave it be.
    if (reset.length === 0 && store.status) throw reading();
    await this.backgrounds.clearAll(tenantId);
    this.logger.log(`History import ${tenantId}: the read of the Direct was reset`);
    return this.get(tenantId);
  }

  /**
   * «Відхилити» on an item of the agency's settings draft in Settings («З вашого Direct»), or «Повернути» to bring it
   * back: its id (`DRAFT_ITEM`) joins or leaves `history_import.agency.rejected`. `draftedAt` names the draft the owner
   * looked at: a read that wrote a new one meanwhile is refused (`draft_changed`), since a place would name another
   * item there. Nothing else in the draft changes.
   */
  async rejectDraftItem(tenantId: string, input: { draftedAt: string; item: string; rejected: boolean }): Promise<HistoryImportView> {
    const [row]: Array<{ agency: AgencySettingsDraft | null }> = await this.dataSource.query(
      `SELECT history_import->'agency' AS agency FROM tenant_onboarding WHERE tenant_id = $1`,
      [tenantId],
    );
    const changed = () => new BadRequestException({ message: 'The draft changed: reload the page', details: { reason: 'draft_changed' } });
    if (!row?.agency || row.agency.draftedAt !== input.draftedAt) throw changed();
    if (!hasDraftItem(row.agency, input.item)) {
      throw new BadRequestException({ message: 'The draft has no such item', details: { reason: 'unknown_item' } });
    }
    const updated = returnedRows<{ tenant_id: string }>(
      await this.dataSource.query(
        `UPDATE tenant_onboarding
            SET history_import = jsonb_set(history_import, '{agency,rejected}', coalesce((
                  SELECT jsonb_agg(DISTINCT item ORDER BY item)
                    FROM (SELECT item FROM jsonb_array_elements_text(coalesce(history_import->'agency'->'rejected', '[]'::jsonb)) AS item
                           WHERE item <> $3
                          UNION SELECT $3 WHERE $4::boolean) AS kept(item)), '[]'::jsonb)),
                updated_at = now()
          WHERE tenant_id = $1 AND history_import->'agency'->>'draftedAt' = $2
          RETURNING tenant_id`,
        [tenantId, input.draftedAt, input.item, input.rejected],
      ),
    );
    if (updated.length === 0) throw changed();
    return this.get(tenantId);
  }

  /**
   * The owner saved a part of Settings (`DRAFT_PARTS`: a section of the agency settings, the notes, the tone) while
   * the draft's suggestions were in it: the parts join `history_import.agency.settled`, and Settings suggests nothing
   * from this draft there again, whatever the owner kept, edited or removed. `draftedAt` names the draft the
   * suggestions came from; a newer one (a read meanwhile) is refused (`draft_changed`) and starts over.
   */
  async settleDraftParts(tenantId: string, input: { draftedAt: string; parts: DraftPart[] }): Promise<HistoryImportView> {
    const updated = returnedRows<{ tenant_id: string }>(
      await this.dataSource.query(
        `UPDATE tenant_onboarding
            SET history_import = jsonb_set(history_import, '{agency,settled}', (
                  SELECT coalesce(jsonb_agg(DISTINCT part ORDER BY part), '[]'::jsonb)
                    FROM (SELECT jsonb_array_elements_text(coalesce(history_import->'agency'->'settled', '[]'::jsonb))
                          UNION SELECT unnest($3::text[])) AS kept(part))),
                updated_at = now()
          WHERE tenant_id = $1 AND history_import->'agency'->>'draftedAt' = $2
          RETURNING tenant_id`,
        [tenantId, input.draftedAt, input.parts],
      ),
    );
    if (updated.length === 0) {
      throw new BadRequestException({ message: 'The draft changed: reload the page', details: { reason: 'draft_changed' } });
    }
    return this.get(tenantId);
  }

  /**
   * The owner approved the tone and examples (possibly edited): the tone
   * becomes the store's, the examples replace any earlier ones from history,
   * and the tone step counts as done. The agent reads the 8 newest examples,
   * so history fills only the room the owner's own examples leave.
   */
  async apply(tenantId: string, input: { tone: string; examples: HistoryExample[] }): Promise<void> {
    const view = await this.get(tenantId);
    if (view.import?.status !== 'done' || !view.import.consent) {
      throw new BadRequestException({ message: 'Nothing to apply yet', details: { reason: 'not_ready' } });
    }
    const tone = input.tone.trim().slice(0, 2000);
    const examples = input.examples
      .map((e) => ({ customer: e.customer.trim().slice(0, 1000), manager: e.manager.trim().slice(0, 1000) }))
      .filter((e) => e.customer && e.manager);

    let added = 0;
    await this.dataSource.transaction(async (manager) => {
      if (tone) {
        await manager.query(
          `INSERT INTO tenant_settings (tenant_id, brand_tone_prompt) VALUES ($1, $2)
           ON CONFLICT (tenant_id) DO UPDATE SET brand_tone_prompt = $2, updated_at = now()`,
          [tenantId, tone],
        );
      }
      await manager.query(`DELETE FROM manager_examples WHERE tenant_id = $1 AND $2 = ANY(tags)`, [tenantId, HISTORY_EXAMPLE_TAG]);
      const [{ own }]: Array<{ own: number }> = await manager.query(
        `SELECT count(*)::int AS own FROM manager_examples WHERE tenant_id = $1 AND is_active AND NOT ($2 = ANY(tags))`,
        [tenantId, HISTORY_EXAMPLE_TAG],
      );
      const room = Math.max(0, AGENT_EXAMPLES - own);
      for (const [i, e] of examples.slice(0, room).entries()) {
        // A second apart, first newest: the agent reads them newest first, in the order the owner saw.
        await manager.query(
          `INSERT INTO manager_examples (tenant_id, customer_message, manager_reply, tags, created_at)
           VALUES ($1, $2, $3, $4, now() - make_interval(secs => $5))`,
          [tenantId, e.customer, e.manager, [HISTORY_EXAMPLE_TAG], i],
        );
        added += 1;
      }
      await manager.query(
        `UPDATE tenant_onboarding SET history_import = history_import || '{"applied": true}'::jsonb, updated_at = now()
          WHERE tenant_id = $1`,
        [tenantId],
      );
    });
    this.logger.log(`History tone and ${added} of ${examples.length} examples applied for ${tenantId}`);
  }

  // ─── The queue ──────────────────────────────────────────────

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (!this.config.get<boolean>('historyImport.workerEnabled')) return;
    if (this.busy) return;
    this.busy = true;
    try {
      await this.queueConnected();
      await this.recoverStale();
      await this.holdForBudget();
      const job = await this.claim();
      if (job) await this.run(job.tenantId, job.state);
    } catch (err) {
      this.logger.error(`History import tick failed: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Stores that agreed to the read and have Instagram connected, but whose
   * import was never requested (the owner closed the tab on the way back from
   * Meta): queue them, so the agreement isn't lost. During a budget pause
   * `holdForBudget` turns them `limited` right after.
   */
  async queueConnected(): Promise<void> {
    await this.dataSource.query(
      `UPDATE tenant_onboarding o
          SET history_import = o.history_import || jsonb_build_object(
                'status', 'queued', 'queuedAt', now(), 'startedAt', null, 'retryAfter', null, 'runId', null,
                'toppedUp', false, 'attempts', 0, 'error', null),
              updated_at = now()
        WHERE o.history_import->>'consent' = 'true'
          AND coalesce(o.history_import->>'status', 'idle') = 'idle'
          AND EXISTS (SELECT 1 FROM connections c
                       WHERE c.tenant_id = o.tenant_id AND c.type = 'instagram' AND c.status = 'connected')`,
    );
  }

  /**
   * A `running` import with no heartbeat for 10 minutes was cut off by a
   * restart: queue it again (that counts as an attempt), so it can't stay
   * `running`, or keep the owner's page polling, forever.
   */
  async recoverStale(): Promise<void> {
    await this.dataSource.query(
      `UPDATE tenant_onboarding
          SET history_import = history_import || CASE
                WHEN coalesce((history_import->>'attempts')::int, 0) + 1 >= $2
                  THEN jsonb_build_object('status', 'failed', 'runId', null, 'error', 'The import was cut off',
                                          'attempts', coalesce((history_import->>'attempts')::int, 0) + 1)
                ELSE jsonb_build_object('status', 'queued', 'runId', null,
                                        'attempts', coalesce((history_import->>'attempts')::int, 0) + 1)
              END,
              updated_at = now()
        WHERE history_import->>'status' = 'running'
          AND coalesce((history_import->>'startedAt')::timestamptz, '-infinity') < now() - make_interval(mins => $1)`,
      [STALE_RUNNING_MINUTES, MAX_ATTEMPTS],
    );
  }

  /** While the app is paused, waiting imports show as `limited` until the pause ends (and the owner's page stops polling). */
  async holdForBudget(): Promise<void> {
    await this.dataSource.query(
      `UPDATE tenant_onboarding o
          SET history_import = o.history_import || jsonb_build_object('status', 'limited', 'retryAfter', b.value->>'pausedUntil'),
              updated_at = now()
         FROM app_state b
        WHERE b.key = $1
          AND (b.value->>'pausedUntil')::timestamptz > now()
          AND o.history_import->>'consent' = 'true'
          AND o.history_import->>'status' IN ('queued', 'limited')
          AND coalesce((o.history_import->>'retryAfter')::timestamptz, '-infinity') < (b.value->>'pausedUntil')::timestamptz`,
      [BUDGET_KEY],
    );
  }

  /**
   * The oldest import that may run now (queued, or limited with its hour up),
   * marked running with a fresh run id. Nothing is claimed while the app's
   * budget is paused or another store's import runs. The advisory lock comes
   * first, in its own statement, so the claim's snapshot already sees a run
   * another process committed while this one waited.
   */
  async claim(): Promise<{ tenantId: string; state: HistoryImport } | null> {
    return this.dataSource.transaction(async (manager) => {
      const [{ locked }]: Array<{ locked: boolean }> = await manager.query(`SELECT pg_try_advisory_xact_lock($1) AS locked`, [CLAIM_LOCK]);
      if (!locked) return null;
      const raw = await manager.query(
        `UPDATE tenant_onboarding o
            SET history_import = o.history_import || jsonb_build_object('status', 'running', 'startedAt', now(), 'runId', $2::text),
                updated_at = now()
          WHERE o.tenant_id = (
            SELECT c.tenant_id FROM tenant_onboarding c
             WHERE c.history_import->>'consent' = 'true'
               AND c.history_import->>'status' IN ('queued', 'limited')
               AND (c.history_import->>'retryAfter' IS NULL OR (c.history_import->>'retryAfter')::timestamptz <= now())
               AND NOT EXISTS (SELECT 1 FROM tenant_onboarding r WHERE r.history_import->>'status' = 'running')
               AND NOT EXISTS (SELECT 1 FROM app_state b
                                WHERE b.key = $1 AND (b.value->>'pausedUntil')::timestamptz > now())
             ORDER BY (c.history_import->>'queuedAt')::timestamptz ASC NULLS LAST
             LIMIT 1
             FOR UPDATE SKIP LOCKED)
          RETURNING o.tenant_id, o.history_import`,
        [BUDGET_KEY, randomUUID()],
      );
      const [row] = returnedRows<{ tenant_id: string; history_import: HistoryImport }>(raw);
      return row ? { tenantId: row.tenant_id, state: row.history_import } : null;
    });
  }

  /**
   * One store's import, start to finish. Never throws. A budget stop leaves
   * it waiting without counting an attempt; a passing error retries with
   * back-off; a lasting one is `failed`; a withdrawn consent writes nothing.
   */
  async run(tenantId: string, state: HistoryImport): Promise<void> {
    const runId = state.runId ?? '';
    try {
      const account = await this.graph.account(tenantId);
      if (!account) {
        await this.finish(tenantId, runId, { status: 'failed', error: 'Instagram is not connected' });
        return;
      }
      const store = await this.store(tenantId);
      if (this.backgrounds && profileRunner(store.profile)?.contactBackgrounds) {
        await this.readBackgrounds(tenantId, runId, account, store, state.queuedAt);
        return;
      }
      const read = await this.read(tenantId, runId, account, historyLimits(store.limits));
      const exchanges = await this.exchanges(tenantId, account, read.threads);
      const stats = { conversations: read.read, messages: read.messages, humanReplies: exchanges.length };
      this.logger.log(
        `History import ${tenantId}: ${read.read} conversations, ${read.messages} messages, ${exchanges.length} human replies (${read.stop})`,
      );

      if (exchanges.length < MIN_HUMAN_REPLIES) {
        const retryAfter = new Date(Date.now() + RETRY_MS).toISOString();
        if (read.stop !== 'done') {
          // Stopped by the budget, not because the store is quiet: wait for the app's pause to end.
          await this.finish(tenantId, runId, { status: 'limited', stats, retryAfter });
        } else if (!state.toppedUp) {
          await this.finish(tenantId, runId, { status: 'queued', stats, retryAfter, toppedUp: true });
        } else {
          await this.finish(tenantId, runId, { status: 'empty', stats, retryAfter: null });
        }
        return;
      }

      await this.heartbeat(tenantId, runId);
      const analysis = await this.analyse(exchanges);
      await this.finish(tenantId, runId, {
        status: 'done',
        stats,
        ...analysis,
        applied: false,
        analyzedAt: new Date().toISOString(),
        retryAfter: null,
        error: null,
      });
    } catch (err) {
      if (err instanceof RunStopped) {
        this.logger.log(`History import ${tenantId} stopped: consent withdrawn or the import was reset`);
        return;
      }
      const message = err instanceof GraphRequestError ? `Graph ${err.status}: ${err.message}` : (err as Error).message;
      const attempts = (state.attempts ?? 0) + 1;
      const retry = isTransient(err) && attempts < MAX_ATTEMPTS;
      this.logger.warn(`History import ${tenantId} ${retry ? `will retry (attempt ${attempts})` : 'failed'}: ${message}`);
      await this.finish(
        tenantId,
        runId,
        retry
          ? { status: 'queued', attempts, error: clip(message, 200), retryAfter: new Date(Date.now() + BACKOFF_MS(attempts)).toISOString() }
          : { status: 'failed', attempts, error: clip(message, 200) },
      ).catch((e) => this.logger.error(`History import ${tenantId}: couldn't record the failure: ${(e as Error).message}`));
    }
  }

  /**
   * Conversations newest first; keep those the shop replied in. Stops at
   * enough conversations, at the budget ceiling, or when Meta refuses; checks
   * before every call that the run still holds (consent, not reset).
   */
  private async read(tenantId: string, runId: string, account: InstagramAccount, limits: HistoryLimits): Promise<ReadResult> {
    const result: ReadResult = { threads: [], read: 0, messages: 0, stop: 'done' };
    let skipped = 0;
    let after: string | null = null;
    try {
      do {
        await this.heartbeat(tenantId, runId);
        const page = await this.graph.conversations(account, after);
        for (const conversation of page.conversations) {
          // A group chat: Meta refuses to read it (code 100, subcode 33), and it isn't a customer talking to the shop.
          if ((conversation.participants?.data?.length ?? 0) > 2) continue;
          await this.gap();
          await this.heartbeat(tenantId, runId);
          let messages: GraphMessage[];
          let usage: number | null;
          try {
            ({ messages, usage } = await this.graph.messages(account, conversation.id, {
              limit: limits.messagesPerConversation,
              stopAtUsage: USAGE_CEILING,
            }));
          } catch (err) {
            const tokenProblem = err instanceof GraphRequestError && (err.status === 401 || err.code === 190);
            if (err instanceof GraphRequestError && !tokenProblem && ++skipped <= SKIPPABLE_ERRORS) continue;
            throw err;
          }
          result.read += 1;
          result.messages += messages.length;
          if (messages.some((m) => m.from?.id === account.accountId)) {
            result.threads.push({ names: customerNames(conversation, messages, account.accountId), messages });
          }
          if (usage !== null) {
            await this.recordUsage(usage);
            if (usage >= USAGE_CEILING) return { ...result, stop: 'budget' };
          }
          if (result.threads.length >= limits.conversations || result.read >= limits.conversations * READ_FACTOR) return result;
        }
        after = page.next;
        if (after) await this.gap();
      } while (after);
    } catch (err) {
      if (err instanceof RateLimitedError) {
        await this.pauseApp();
        return { ...result, stop: 'limited' };
      }
      throw err;
    }
    return result;
  }

  /**
   * The store as a run needs it: its profile, how much history it reads (`store_configs.flow_config.historyImport`,
   * else the defaults), and for an agency its name, timezone and services.
   */
  private async store(tenantId: string): Promise<StoreFacts> {
    const [row]: Array<{ name: string | null; timezone: string | null; profile: string | null; limits: unknown; services: unknown }> =
      await this.dataSource.query(
        `SELECT t.name, t.timezone, sc.agent_profile AS profile, sc.flow_config->'historyImport' AS limits,
                sc.flow_config->'agency'->'services' AS services
           FROM tenants t LEFT JOIN store_configs sc ON sc.tenant_id = t.id
          WHERE t.id = $1`,
        [tenantId],
      );
    const services = Array.isArray(row?.services)
      ? (row.services as Array<{ title?: unknown; aliases?: unknown }>).flatMap((s) => {
          const title = typeof s?.title === 'string' ? s.title : null;
          const aliases = Array.isArray(s?.aliases) ? s.aliases.filter((a): a is string => typeof a === 'string') : [];
          return title ? [aliases.length > 0 ? `${title} (${aliases.join(', ')})` : title] : [];
        })
      : [];
    return {
      name: row?.name ?? '',
      timezone: row?.timezone || 'Europe/Kyiv',
      profile: row?.profile ?? null,
      limits: row?.limits,
      services,
    };
  }

  /**
   * An agency store's read (stage 5a): its newest one-to-one conversations, every one (also those nobody answered),
   * each read and kept as the contact's background (`ContactBackgroundsService.summarise`), saved as it's done. Skipped:
   * a conversation forgotten by the owner, and one already read since this read was asked for (`queuedAt`, which the
   * claim keeps across a pause at Meta's limit), so a run cut short by Meta's budget resumes an hour later where it
   * stopped. Everything else is read again. The shop's tone and terms aren't drafted for an agency.
   */
  private async readBackgrounds(
    tenantId: string,
    runId: string,
    account: InstagramAccount,
    store: StoreFacts,
    queuedAt: string | null | undefined,
  ): Promise<void> {
    const backgrounds = this.backgrounds!;
    const limits = historyLimits(store.limits, AGENCY_LIMITS);
    const stats: Omit<HistoryBackgroundStats, 'readAt'> = {
      conversations: 0,
      read: 0,
      summarised: 0,
      labelOnly: 0,
      noWords: 0,
      alreadyRead: 0,
      forgotten: 0,
      failed: 0,
      messages: 0,
    };
    let stop: 'done' | 'budget' | 'limited' = 'done';
    let skipped = 0;
    let after: string | null = null;
    // When this read was asked for: a row read since then was read by this read (before a pause at Meta's limit).
    const since = queuedAt ? Date.parse(queuedAt) : NaN;
    try {
      pages: do {
        await this.heartbeat(tenantId, runId);
        const page = await this.graph.conversations(account, after);
        if (page.usage !== null) {
          await this.recordUsage(page.usage);
          if (page.usage >= USAGE_CEILING) {
            stop = 'budget';
            break;
          }
        }
        for (const conversation of page.conversations) {
          if (stats.conversations >= limits.conversations) break pages;
          // A group chat: Meta refuses to read it, and it isn't one contact talking to the agency.
          if ((conversation.participants?.data?.length ?? 0) > 2) continue;
          const contact = conversation.participants?.data?.find((p) => p.id !== account.accountId);
          if (!contact) continue;
          stats.conversations += 1;

          const known = await backgrounds.existing(tenantId, 'instagram', contact.id);
          if (known?.hidden) {
            stats.forgotten += 1;
            continue;
          }
          if (known && Number.isFinite(since) && known.readAt.getTime() >= since) {
            stats.alreadyRead += 1;
            continue;
          }

          await this.gap();
          await this.heartbeat(tenantId, runId);
          let messages: GraphMessage[];
          let usage: number | null;
          try {
            ({ messages, usage } = await this.graph.messages(account, conversation.id, {
              limit: limits.messagesPerConversation,
              stopAtUsage: USAGE_CEILING,
            }));
          } catch (err) {
            const tokenProblem = err instanceof GraphRequestError && (err.status === 401 || err.code === 190);
            if (err instanceof GraphRequestError && !tokenProblem && ++skipped <= SKIPPABLE_ERRORS) {
              stats.failed += 1;
              continue;
            }
            throw err;
          }
          stats.read += 1;
          stats.messages += messages.length;

          await this.heartbeat(tenantId, runId);
          const outcome = await backgrounds.summarise({
            tenantId,
            channel: 'instagram',
            externalUserId: contact.id,
            username: contact.username ?? null,
            accountId: account.accountId,
            names: customerNames(conversation, messages, account.accountId),
            messages,
            threadUpdatedAt: conversation.updated_time ?? null,
            source: 'batch',
            timezone: store.timezone,
            agency: { name: store.name, services: store.services },
            notes: true,
          });
          if (outcome.status === 'saved') {
            stats.summarised += 1;
            if (LABEL_ONLY.has(outcome.kind)) stats.labelOnly += 1;
          } else if (outcome.status === 'no_words') {
            stats.noWords += 1;
          } else if (outcome.status === 'hidden') {
            stats.forgotten += 1;
          } else if (outcome.status === 'failed') {
            stats.failed += 1;
          }

          if (usage !== null) {
            await this.recordUsage(usage);
            if (usage >= USAGE_CEILING) {
              stop = 'budget';
              break pages;
            }
          }
        }
        after = page.next;
        if (after) await this.gap();
      } while (after && stats.conversations < limits.conversations);
    } catch (err) {
      if (!(err instanceof RateLimitedError)) throw err;
      await this.pauseApp();
      stop = 'limited';
    }

    const result: HistoryBackgroundStats = { ...stats, readAt: new Date().toISOString() };
    this.logger.log(
      `History import ${tenantId} (backgrounds): ${stats.conversations} conversations, ${stats.read} read, ` +
        `${stats.summarised} kept, ${stats.alreadyRead} already read, ${stats.failed} failed (${stop})`,
    );
    if (stop !== 'done') {
      // Stopped by Meta's budget: the app's pause ends in an hour, and the next run picks up where this one stopped.
      await this.finish(tenantId, runId, { status: 'limited', backgrounds: result, retryAfter: new Date(Date.now() + RETRY_MS).toISOString() });
      return;
    }
    // The settings draft from every conversation's notes (step 2). A failed call keeps the earlier draft.
    let agency: AgencySettingsDraft | null | undefined;
    try {
      agency = await this.draftSettings(tenantId, runId, store);
    } catch (err) {
      if (err instanceof RunStopped) throw err;
      this.logger.warn(`History import ${tenantId}: the settings draft failed, the earlier one stays: ${(err as Error).message}`);
    }
    await this.finish(tenantId, runId, {
      status: stats.conversations === 0 ? 'empty' : 'done',
      backgrounds: result,
      ...(agency !== undefined && { agency }),
      analyzedAt: result.readAt,
      retryAfter: null,
      error: null,
    });
  }

  /**
   * A draft of the agency's settings from every conversation's notes (stage 5a, step 2): one model call groups the
   * services and the prices quoted, «що входить» texts, questions, declines, the call, the job-seeker and vendor
   * replies, a tone paragraph and examples (`settings-draft.ts`). Null when no conversation has notes; a model failure
   * throws, and the caller keeps the earlier draft.
   */
  async draftSettings(tenantId: string, runId: string, store: Pick<StoreFacts, 'timezone'>): Promise<AgencySettingsDraft | null> {
    const notes = await this.backgrounds!.notesForDraft(tenantId);
    if (notes.length === 0) return null;
    const { text, used } = notesText(notes, store.timezone);
    await this.heartbeat(tenantId, runId);
    const resolved = this.models.resolve({});
    const result = await generateText({
      model: resolved.model,
      instructions: DRAFT_INSTRUCTIONS,
      output: Output.object({ schema: draftSchema, name: 'agency_settings_draft' }),
      messages: [{ role: 'user', content: text }],
      providerOptions: resolved.providerOptions,
      maxRetries: 2,
      abortSignal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
    });
    if (!result.output) throw new Error('The settings draft returned nothing');
    return cleanDraft(result.output, used, new Date());
  }

  /**
   * Human replies across the threads, redacted. After the connection a shop
   * message counts only if it's one the manager typed: the echo saved as a
   * `manager` message (`instagram_sent_mids` can't say, it's pruned after 30
   * days and older bot ids have another format).
   */
  private async exchanges(tenantId: string, account: InstagramAccount, threads: ReadThread[]): Promise<Array<Exchange & { conversation: number }>> {
    const after = threads.flatMap((t) =>
      t.messages.filter((m) => m.from?.id === account.accountId && Date.parse(m.created_time) >= account.connectedAt.getTime()).map((m) => m.id),
    );
    const typed = new Set<string>();
    if (after.length > 0) {
      const rows: Array<{ mid: string }> = await this.dataSource.query(
        `SELECT external_message_id AS mid FROM messages
          WHERE tenant_id = $1 AND role = 'manager' AND external_message_id = ANY($2::text[])`,
        [tenantId, after],
      );
      for (const r of rows) typed.add(r.mid);
    }
    return threads.flatMap((t, i) =>
      humanExchanges(t.messages, account.accountId, account.connectedAt, typed, {
        customer: (text) => redactCustomer(text, t.names),
        manager: (text) => redact(text, t.names),
      }).map((e) => ({ conversation: i + 1, ...e })),
    );
  }

  /** One model call: the tone, its chips, example replies and the shop's terms. */
  async analyse(exchanges: Array<Exchange & { conversation: number }>): Promise<HistoryAnalysis> {
    const blocks: string[] = [];
    let size = 0;
    let current = 0;
    for (const e of exchanges) {
      const block = `${e.conversation !== current ? `### Розмова ${e.conversation}\n` : ''}Клієнт: ${e.customer}\nМагазин: ${e.manager}`;
      if (size + block.length > INPUT_MAX_CHARS) break;
      blocks.push(block);
      size += block.length + 2;
      current = e.conversation;
    }

    const resolved = this.models.resolve({});
    const result = await generateText({
      model: resolved.model,
      instructions: ANALYSIS_INSTRUCTIONS,
      output: Output.object({ schema: analysisSchema, name: 'shop_profile' }),
      messages: [{ role: 'user', content: blocks.join('\n\n') }],
      providerOptions: resolved.providerOptions,
      maxRetries: 2,
      abortSignal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
    });
    if (!result.output) throw new Error('The analysis returned nothing');
    return cleanAnalysis(result.output);
  }

  // ─── The app-wide budget ────────────────────────────────────

  /** The latest `x-app-usage` reading; at the ceiling, every store's reads pause until the reading is an hour old. */
  private recordUsage(usage: number): Promise<void> {
    return recordGraphUsage(this.dataSource, usage);
  }

  /** Meta refused (code 4 or another throttle): nobody reads for an hour. */
  private pauseApp(): Promise<void> {
    return pauseGraphReads(this.dataSource);
  }

  // ─── Writing the run's state ────────────────────────────────

  /** Still this run's, with consent: refresh `startedAt`. Otherwise stop the run where it is. */
  private async heartbeat(tenantId: string, runId: string): Promise<void> {
    const raw = await this.dataSource.query(
      `UPDATE tenant_onboarding SET history_import = history_import || jsonb_build_object('startedAt', now())
        WHERE tenant_id = $1 AND history_import->>'runId' = $2
          AND history_import->>'status' = 'running' AND history_import->>'consent' = 'true'
        RETURNING tenant_id`,
      [tenantId, runId],
    );
    if (returnedRows(raw).length === 0) throw new RunStopped();
  }

  /** The run's outcome, written only while the run still holds the import and consent stands. */
  private async finish(tenantId: string, runId: string, patch: Partial<HistoryImport>): Promise<void> {
    await this.dataSource.query(
      `UPDATE tenant_onboarding SET history_import = history_import || $3::jsonb, updated_at = now()
        WHERE tenant_id = $1 AND history_import->>'runId' = $2 AND history_import->>'consent' = 'true'`,
      [tenantId, runId, JSON.stringify({ ...patch, runId: null })],
    );
  }

  private gap(): Promise<void> {
    return this.callGapMs > 0 ? new Promise((resolve) => setTimeout(resolve, this.callGapMs)) : Promise.resolve();
  }
}

/** Trim and cap what the model returned; drop examples that carry a price, a name or anything personal. */
export function cleanAnalysis(out: z.infer<typeof analysisSchema>): HistoryAnalysis {
  const traits = [...new Set(out.traits.map((t) => t.trim()).filter(Boolean))].map((t) => clip(t, 40)).slice(0, 6);
  const examples = out.examples
    .map((e) => ({ customer: e.customer.trim(), manager: e.manager.trim() }))
    .filter((e) => e.customer && e.manager)
    .filter((e) => !PRICE.test(`${e.customer}\n${e.manager}`) && !hasPersonalData(`${e.customer}\n${e.manager}`))
    .map((e) => ({ customer: clip(e.customer, 500), manager: clip(e.manager, 500) }))
    .slice(0, 8);
  const facts: HistoryFact[] = out.facts
    .map((f) => ({ section: f.section, text: f.text.trim(), count: Math.max(1, Math.round(f.count) || 1) }))
    .filter((f) => (FACT_SECTIONS as readonly string[]).includes(f.section) && f.text && !hasPersonalData(f.text))
    .map((f) => ({ ...f, text: clip(f.text, 300) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);
  return { tone: out.tone.trim() ? clip(out.tone.trim(), 1500) : null, traits, examples, facts };
}
