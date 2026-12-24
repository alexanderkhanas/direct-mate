import { Logger } from '@nestjs/common';
import type { DataSource, QueryRunner } from 'typeorm';
import { unlink } from 'fs/promises';
import { uploadPath } from '../../common/uploads';
import { returnedRows } from '../../common/db';
import type { MessageAttachment } from '../conversations/entities/message.entity';
import { scrubAttachments, scrubText, type KnownPersonalData } from './scrub-text';

/** Conversations per store per run; a store just switched on with a long history catches up over a few nights. */
export const SCRUB_BATCH = 500;

export interface ScrubCounts {
  conversations: number;
  /** Messages whose text or attachments changed. */
  messages: number;
  /** Our copies of customers' photos and voice messages, deleted. */
  files: number;
  /** Checkout details cleared. */
  checkouts: number;
  traces: number;
  /** Lead briefs (agency) whose contact, answers, summary and call time were cleared. */
  briefs: number;
  /** The agency agent's questions to its team whose question, quote and answer were cleared. */
  teamQuestions: number;
  /** The agency agent's messages to its team about a current client whose note and quote were cleared (stage 3e). */
  teamNotices: number;
  /** Replies held for the team's approval (hybrid mode) that lost their text. */
  replyDrafts: number;
  /** Facts the team gave about one lead, cleared with the lead's data (store-wide facts stay). */
  teamFacts: number;
  /** Customer records whose name, username and phone were cleared. */
  customers: number;
  /** The agency's backgrounds of earlier conversations (stage 5a) whose username was cleared. */
  backgrounds: number;
  /** Learning mode's pairs of a customer's message and the manager's reply («Навчання») whose text changed. */
  learningPairs: number;
}

export interface StoreScrubResult extends ScrubCounts {
  tenantId: string;
  slug: string;
  days: number;
}

interface Store {
  id: string;
  slug: string;
  days: number;
}

/** Conversations quiet for the store's number of days, not scrubbed since their last message, and not mid-turn. */
const DUE_CONVERSATIONS = `
  SELECT c.id, c.customer_id
    FROM conversations c
   WHERE c.tenant_id = $1
     AND c.last_message_at < now() - make_interval(days => $2)
     AND (c.personal_data_scrubbed_at IS NULL OR c.personal_data_scrubbed_at < c.last_message_at)
     AND (c.processing_until IS NULL OR c.processing_until < now())
   ORDER BY c.last_message_at
   LIMIT $3`;

/** The conversation's checkout details; the order keeps its items, total and status. */
const CLEAR_CHECKOUT = `
  UPDATE checkout_customer_info i
     SET full_name = NULL, phone = NULL, city = NULL, branch = NULL, comment = NULL, updated_at = now()
    FROM checkout_sessions s
   WHERE s.id = i.checkout_session_id AND s.conversation_id = $1 AND s.tenant_id = $2
     AND (i.full_name IS NOT NULL OR i.phone IS NOT NULL OR i.city IS NOT NULL OR i.branch IS NOT NULL OR i.comment IS NOT NULL)
  RETURNING i.id`;

/**
 * The conversation's lead briefs (the agency agent's) lose the contact and what they said: nick, phone, name,
 * answers, summary, preferred call time. Kind, services, status and dates stay.
 */
export const CLEAR_BRIEFS = `
  UPDATE lead_briefs
     SET contact_telegram = NULL, contact_phone = NULL, contact_name = NULL, answers = '{}'::jsonb, summary = NULL,
         preferred_call_time = NULL, card_changes = NULL, card_due_at = NULL, updated_at = now()
   WHERE conversation_id = $1 AND tenant_id = $2
     AND (contact_telegram IS NOT NULL OR contact_phone IS NOT NULL OR contact_name IS NOT NULL OR answers <> '{}'::jsonb
          OR summary IS NOT NULL OR preferred_call_time IS NOT NULL OR card_changes IS NOT NULL)
  RETURNING id`;

/**
 * The conversation's questions to the agency's team (stage 3c) lose what the contact and the team said: the agent's
 * question, the contact's quoted words and the answer. Number, status and dates stay.
 */
export const CLEAR_TEAM_QUESTIONS = `
  UPDATE team_questions
     SET question = NULL, contact_words = NULL, answer = NULL, updated_at = now()
   WHERE conversation_id = $1 AND tenant_id = $2
     AND (question IS NOT NULL OR contact_words IS NOT NULL OR answer IS NOT NULL)
  RETURNING id`;

/**
 * The conversation's replies held for the team's approval (hybrid mode, stage 6) lose what the contact, the agent and
 * the team said: the contact's quoted words, the drafted reply, what went with it, the team's feedback and the stored
 * outcome. Status, dates, who approved and where the card went in Telegram stay. A draft still open is left: it is
 * about to be sent, and a conversation with one isn't quiet.
 */
export const CLEAR_REPLY_DRAFTS = `
  UPDATE reply_drafts
     SET contact_words = NULL, reply_text = NULL, extras = '[]'::jsonb, feedback = NULL, outcome = NULL, updated_at = now()
   WHERE conversation_id = $1 AND tenant_id = $2
     AND status NOT IN ('pending', 'approved', 'rework', 'sending')
     AND (contact_words IS NOT NULL OR reply_text IS NOT NULL OR feedback IS NOT NULL OR outcome IS NOT NULL)
  RETURNING id`;

/**
 * The conversation's messages to the agency's team about a current client (stage 3e) lose what the agent and the
 * contact said: the note and the contact's quoted words. Mode, date and where it went in Telegram stay.
 */
export const CLEAR_TEAM_NOTICES = `
  UPDATE team_notices
     SET text = NULL, contact_words = NULL
   WHERE conversation_id = $1 AND tenant_id = $2
     AND (text IS NOT NULL OR contact_words IS NOT NULL)
  RETURNING id`;

/**
 * The team's facts about one lead (stage 3c) go with that lead's data: when the customer has nothing left to scrub
 * (the condition of `CLEAR_CUSTOMERS`), each of their facts loses its text and stops being used. Store-wide facts stay.
 */
export const CLEAR_LEAD_FACTS = `
  UPDATE team_facts f
     SET text = NULL, removed_at = COALESCE(f.removed_at, now()), updated_at = now()
    FROM customers cu
   WHERE f.tenant_id = $1 AND f.scope = 'contact' AND f.text IS NOT NULL AND cu.id = f.customer_id
     AND COALESCE(cu.last_seen_at, '-infinity'::timestamptz) < now() - make_interval(days => $2)
     AND NOT EXISTS (
       SELECT 1 FROM conversations c
        WHERE c.customer_id = cu.id AND c.last_message_at IS NOT NULL
          AND (c.last_message_at >= now() - make_interval(days => $2)
               OR c.personal_data_scrubbed_at IS NULL OR c.personal_data_scrubbed_at < c.last_message_at))
  RETURNING f.id`;

/**
 * The conversation's traces lose everything the customer or the agent wrote:
 * the history given to the agent, tool inputs and results, replies, guard
 * findings. What stays is technical: model, usage, timing, decision, handoff
 * and silent reasons, the engagement rule, error, and each step's tool names
 * (the analytics funnel counts them).
 */
export const CLEAR_TRACES = `
  UPDATE conversation_traces t
     SET inbound_message_text = NULL, inbound_media_ref = NULL, recent_messages = NULL, outbound_reply = NULL,
         guard_results = NULL, trace_steps = '[]'::jsonb,
         agent_steps = CASE WHEN jsonb_typeof(t.agent_steps) = 'array' THEN (
           SELECT COALESCE(jsonb_agg(jsonb_build_object('toolCalls', (
             SELECT COALESCE(jsonb_agg(jsonb_build_object('toolName', call->>'toolName')), '[]'::jsonb)
               FROM jsonb_array_elements(CASE WHEN jsonb_typeof(step->'toolCalls') = 'array' THEN step->'toolCalls' ELSE '[]'::jsonb END) call
           ))), '[]'::jsonb)
             FROM jsonb_array_elements(t.agent_steps) step
         ) ELSE NULL END
   WHERE t.conversation_id = $1 AND t.tenant_id = $2
  RETURNING t.id`;

/**
 * Customers with nothing left to scrub: quiet for the store's number of days in
 * every conversation, each scrubbed since its last message. Their Instagram id
 * stays (replies need it); the username comes back from the profile with their
 * next message. The agency agent's standing (`agent_standing`, its reason and
 * dates) stays too: codes and dates, no personal data, so a muted contact stays
 * muted (the never-answer list's mute outlives the username it matched).
 */
export const CLEAR_CUSTOMERS = `
  UPDATE customers cu
     SET username = NULL, full_name = NULL, phone = NULL, metadata = NULL, updated_at = now()
   WHERE cu.tenant_id = $1
     AND (cu.username IS NOT NULL OR cu.full_name IS NOT NULL OR cu.phone IS NOT NULL OR cu.metadata IS NOT NULL)
     AND COALESCE(cu.last_seen_at, '-infinity'::timestamptz) < now() - make_interval(days => $2)
     AND NOT EXISTS (
       SELECT 1 FROM conversations c
        WHERE c.customer_id = cu.id AND c.last_message_at IS NOT NULL
          AND (c.last_message_at >= now() - make_interval(days => $2)
               OR c.personal_data_scrubbed_at IS NULL OR c.personal_data_scrubbed_at < c.last_message_at))
  RETURNING cu.id`;

/**
 * The agency's backgrounds of earlier conversations (stage 5a) keep the contact's username only for the owner's
 * review: it goes once the read is the store's number of days old. The summary stays: it was written with personal
 * data already taken out, like a scrubbed message's text.
 */
export const CLEAR_BACKGROUND_USERNAMES = `
  UPDATE contact_backgrounds
     SET username = NULL, updated_at = now()
   WHERE tenant_id = $1 AND username IS NOT NULL AND read_at < now() - make_interval(days => $2)
  RETURNING id`;

/**
 * Takes customers' personal data out of what a store keeps, for stores that
 * switched it on (`tenant_settings.personal_data_scrub_days`): once a
 * conversation has been quiet that many days, its messages (text, voice
 * transcripts, quotes) are scrubbed (`scrubText`), its checkout details,
 * lead briefs, questions and messages to the team and trace contents cleared, our copies of
 * the customer's photos and voice messages deleted, and then the team's facts
 * about the customer and the customer's name and username; the usernames kept
 * with an agency's backgrounds go once the read is that many days old.
 *
 * One transaction per store; a dry run does the same work and rolls it back,
 * so its counts are what a real run would change, and deletes no files.
 * Removal by patterns can't be complete: a name written in Latin or a bare
 * branch number can stay.
 */
export class PersonalDataScrubber {
  constructor(
    private readonly dataSource: DataSource,
    private readonly logger: Pick<Logger, 'log' | 'error' | 'warn'> = new Logger(PersonalDataScrubber.name),
  ) {}

  async run(options: { tenantSlug?: string; dryRun?: boolean; limit?: number } = {}): Promise<StoreScrubResult[]> {
    const stores: Store[] = await this.dataSource.query(
      `SELECT t.id, t.slug, ts.personal_data_scrub_days AS days
         FROM tenant_settings ts JOIN tenants t ON t.id = ts.tenant_id
        WHERE ts.personal_data_scrub_days IS NOT NULL AND ($1::text IS NULL OR t.slug = $1)
        ORDER BY t.slug`,
      [options.tenantSlug ?? null],
    );
    const results: StoreScrubResult[] = [];
    for (const store of stores) {
      try {
        results.push(await this.scrubStore(store, options.dryRun ?? false, options.limit ?? SCRUB_BATCH));
      } catch (err) {
        this.logger.error(`Personal data scrub of ${store.slug} failed: ${(err as Error).message}`);
      }
    }
    return results;
  }

  private async scrubStore(store: Store, dryRun: boolean, limit: number): Promise<StoreScrubResult> {
    const counts: ScrubCounts = {
      conversations: 0,
      messages: 0,
      files: 0,
      checkouts: 0,
      traces: 0,
      briefs: 0,
      teamQuestions: 0,
      teamNotices: 0,
      replyDrafts: 0,
      teamFacts: 0,
      customers: 0,
      backgrounds: 0,
      learningPairs: 0,
    };
    const prefix = `/uploads/customer-media/${store.id}/`;
    const files = new Set<string>();
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      const due: Array<{ id: string; customer_id: string }> = await runner.query(DUE_CONVERSATIONS, [store.id, store.days, limit]);
      // Gathered before anything is cleared: a customer's earlier checkout names their later conversations too.
      const known = new Map<string, KnownPersonalData>();
      for (const customerId of new Set(due.map((c) => c.customer_id))) {
        known.set(customerId, await this.knownAbout(runner, store.id, customerId));
      }
      const removedAt = new Date().toISOString();

      for (const conversation of due) {
        const about = known.get(conversation.customer_id)!;
        const messages: Array<{ id: string; text: string | null; attachments: MessageAttachment[] | null }> = await runner.query(
          `SELECT id, text, attachments FROM messages WHERE conversation_id = $1 AND tenant_id = $2`,
          [conversation.id, store.id],
        );
        for (const message of messages) {
          const text = message.text ? scrubText(message.text, about) : message.text;
          const attachments = scrubAttachments(message.attachments, about, prefix, removedAt);
          if (text === message.text && !attachments.changed) continue;
          await runner.query(`UPDATE messages SET text = $2, attachments = $3::jsonb WHERE id = $1`, [
            message.id,
            text,
            attachments.attachments ? JSON.stringify(attachments.attachments) : null,
          ]);
          counts.messages += 1;
          attachments.files.forEach((file) => files.add(file));
        }
        counts.checkouts += returnedRows(await runner.query(CLEAR_CHECKOUT, [conversation.id, store.id])).length;
        counts.traces += returnedRows(await runner.query(CLEAR_TRACES, [conversation.id, store.id])).length;
        counts.briefs += returnedRows(await runner.query(CLEAR_BRIEFS, [conversation.id, store.id])).length;
        counts.teamQuestions += returnedRows(await runner.query(CLEAR_TEAM_QUESTIONS, [conversation.id, store.id])).length;
        counts.teamNotices += returnedRows(await runner.query(CLEAR_TEAM_NOTICES, [conversation.id, store.id])).length;
        counts.replyDrafts += returnedRows(await runner.query(CLEAR_REPLY_DRAFTS, [conversation.id, store.id])).length;
        counts.learningPairs += await this.scrubLearningPairs(runner, store.id, conversation.id, about);
        // With it, a handoff notice no chat ever got: it quotes the contact.
        await runner.query(
          `UPDATE conversations
              SET personal_data_scrubbed_at = now(), handoff_notice = NULL, handoff_notice_at = NULL, handoff_notice_due_at = NULL
            WHERE id = $1`,
          [conversation.id],
        );
        counts.conversations += 1;
      }

      // Before the customers: the same «nothing left to scrub» condition, read while their rows still hold it.
      counts.teamFacts = returnedRows(await runner.query(CLEAR_LEAD_FACTS, [store.id, store.days])).length;
      counts.customers = returnedRows(await runner.query(CLEAR_CUSTOMERS, [store.id, store.days])).length;
      counts.backgrounds = returnedRows(await runner.query(CLEAR_BACKGROUND_USERNAMES, [store.id, store.days])).length;
      if (files.size > 0) {
        await runner.query(`UPDATE instagram_media_mappings SET image_path = NULL WHERE tenant_id = $1 AND image_path = ANY($2::text[])`, [
          store.id,
          [...files],
        ]);
      }
      counts.files = files.size;
      if (dryRun) await runner.rollbackTransaction();
      else await runner.commitTransaction();
    } catch (err) {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      throw err;
    } finally {
      await runner.release();
    }

    // Only once the database no longer points at them.
    if (!dryRun) for (const url of files) await this.deleteFile(url, prefix);
    const summary = Object.entries(counts).map(([what, n]) => `${n} ${what}`).join(', ');
    this.logger.log(`Personal data scrub${dryRun ? ' (dry run)' : ''} of ${store.slug}, quiet ${store.days}+ days: ${summary}`);
    return { tenantId: store.id, slug: store.slug, days: store.days, ...counts };
  }

  /** The customer's names and phones from their record, every checkout they filled in, and their lead briefs. */
  /**
   * Learning mode's pairs from this conversation (`extracted_conversation_fragments`, a customer's message and the
   * manager's reply, with the agent's draft beside them) for the owner to review on «Навчання»: their text goes through
   * `scrubText` like the messages it copies. The pair stays, so a review or an applied example still works.
   */
  private async scrubLearningPairs(runner: QueryRunner, tenantId: string, conversationId: string, about: KnownPersonalData): Promise<number> {
    const pairs: Array<{ id: string; transcript_json: unknown; bot_reply: string | null }> = await runner.query(
      `SELECT id, transcript_json, bot_reply FROM extracted_conversation_fragments WHERE conversation_id = $1 AND tenant_id = $2`,
      [conversationId, tenantId],
    );
    let changed = 0;
    for (const pair of pairs) {
      const turns = Array.isArray(pair.transcript_json) ? (pair.transcript_json as Array<{ speaker?: unknown; text?: unknown }>) : [];
      const transcript = turns.map((t) => (typeof t?.text === 'string' ? { ...t, text: scrubText(t.text, about) } : t));
      const reply = pair.bot_reply ? scrubText(pair.bot_reply, about) : pair.bot_reply;
      if (JSON.stringify(transcript) === JSON.stringify(turns) && reply === pair.bot_reply) continue;
      await runner.query(`UPDATE extracted_conversation_fragments SET transcript_json = $2::jsonb, bot_reply = $3 WHERE id = $1`, [
        pair.id,
        JSON.stringify(transcript),
        reply,
      ]);
      changed += 1;
    }
    return changed;
  }

  private async knownAbout(runner: QueryRunner, tenantId: string, customerId: string): Promise<KnownPersonalData> {
    const rows: Array<{ username?: string | null; full_name: string | null; phone: string | null }> = [
      ...(await runner.query(`SELECT username, full_name, phone FROM customers WHERE id = $1 AND tenant_id = $2`, [customerId, tenantId])),
      ...(await runner.query(
        `SELECT i.full_name, i.phone FROM checkout_customer_info i JOIN checkout_sessions s ON s.id = i.checkout_session_id
          WHERE s.customer_id = $1 AND s.tenant_id = $2`,
        [customerId, tenantId],
      )),
      // A Telegram nick is matched like a username (with or without @).
      ...(await runner.query(
        `SELECT contact_telegram AS username, contact_name AS full_name, contact_phone AS phone
           FROM lead_briefs WHERE customer_id = $1 AND tenant_id = $2`,
        [customerId, tenantId],
      )),
    ];
    const present = (values: Array<string | null | undefined>) => [...new Set(values.filter((v): v is string => !!v?.trim()))];
    return {
      names: present(rows.flatMap((r) => [r.username, r.full_name])),
      phones: present(rows.map((r) => r.phone)),
    };
  }

  /** A customer's file in this store's folder; one already gone is fine. */
  private async deleteFile(url: string, prefix: string): Promise<void> {
    const path = url.startsWith(prefix) ? uploadPath(url) : null;
    if (!path) return;
    try {
      await unlink(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.logger.warn(`Couldn't delete ${url}: ${(err as Error).message}`);
    }
  }
}
