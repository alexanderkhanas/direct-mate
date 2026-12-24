import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import { returnedRows } from '../../common/db';
import {
  SentTelegramMessage,
  TapOutcome,
  TelegramReply,
  TelegramService,
  TelegramTap,
} from '../notifications/telegram.service';
import {
  cardButtons,
  cardText,
  CardState,
  clockTime,
  cutMessage,
  DraftCopy,
  feedbackAnswer,
  asksToRemember,
  MAX_REWORKS,
  reminderText,
  reworkQuestion,
  sinceLabel,
  tapToast,
} from './reply-drafts-text';

/** A draft is offered again an hour after its card went unanswered. */
const REMIND_AFTER_MINUTES = 60;
/** Instagram lets a business write for 24 hours after the contact's last message. */
const WINDOW_HOURS = 24;
/** The second reminder goes this long after the contact's last message. */
const LATE_REMIND_AFTER_HOURS = 20;
/** A draft still «sending» after this long was lost with its process. */
const STUCK_SENDING_MINUTES = 10;
const FEEDBACK_MAX = 1000;

const OPEN = `('pending', 'approved', 'rework', 'sending')`;
/** The contact wrote after the turn that drafted it: the draft no longer answers what they said last. */
const NEWER_INBOUND = `EXISTS (SELECT 1 FROM messages m
                               WHERE m.conversation_id = d.conversation_id AND m.role = 'user' AND m.created_at > d.turn_started_at)`;
/** When the contact last wrote in the draft's conversation. */
const LAST_SAID = `(SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = d.conversation_id AND m.role = 'user')`;
const TAP = /^rd:([arx]):([0-9a-f-]{36})$/i;

/** What the card of a draft that closed without anyone's tap should say; null for one still open, or closed by a tap. */
function closedState(status: string, reason: string | null): CardState | null {
  if (status === 'stale') return { is: 'stale', reason: reason === 'team_answered' ? 'team_answered' : 'contact_wrote' };
  if (status === 'cancelled') return { is: 'cancelled', reason: reason === 'manager' ? 'manager' : reason === 'paused' ? 'paused' : 'mode' };
  if (status === 'replaced') return { is: 'replaced' };
  if (status === 'expired') return { is: 'expired' };
  return null;
}

/** What the turn runner hands over to keep: the card's content and what it needs to commit the reply later. */
export interface DraftInput {
  tenantId: string;
  conversationId: string;
  customerId: string;
  /** `demo`: the simulator. Recorded, never posted to Telegram. */
  mode: 'live' | 'demo';
  traceId: string;
  /** When the turn started: a message from the contact after it makes the draft stale. */
  turnStartedAt: Date;
  contactWords: string;
  reply: string;
  /** What else goes with the reply (`extraLines`). */
  extras: string[];
  /** What `TurnRunner.sendDraft` commits on approval. */
  outcome: Record<string, unknown>;
  /** The draft this one reworks. */
  replacesId?: string | null;
  /** The store's reply delay drawn for this reply, in seconds; null when the store has none. */
  delaySeconds: number | null;
  /** A reminder (stage 7): the agent's message the contact hadn't answered. The card says it is a reminder. */
  quietSince?: Date | null;
}

export interface CreatedDraft {
  id: string;
  round: number;
  /** The card as the team gets it. */
  card: string;
}

/** What the channel does next for a conversation of a store in hybrid mode. */
export type NextStep =
  /** Nothing is held: an ordinary turn, whose reply becomes a draft. */
  | { do: 'run' }
  /** The team asked for a rework of this draft. */
  | { do: 'revise'; draftId: string }
  /** An approved draft whose time has come. */
  | { do: 'send'; draftId: string }
  /** An approved draft that goes later, or one being sent: look again then. */
  | { do: 'wait'; until: Date }
  /** A draft waits for the team and nothing new happened. */
  | { do: 'idle' };

/** What a rework is given: the draft it replaces and everything the team said about this reply so far. */
export interface Revision {
  reply: string;
  feedback: string[];
  round: number;
  /** The drafts of this reply, every round: their feedback is `feedback`, not the conversation's earlier feedback. */
  chain: string[];
}

/** The earlier feedback a turn reads, at most: the newest, each cut to `FEEDBACK_MAX`. */
const EARLIER_FEEDBACK_MAX = 10;

/** A draft claimed for sending: what the runner commits. */
export interface ClaimedDraft {
  id: string;
  mode: 'live' | 'demo';
  outcome: Record<string, unknown>;
  approvedBy: string | null;
  round: number;
  traceId: string | null;
}

interface DraftRow {
  id: string;
  tenant_id: string;
  conversation_id: string;
  customer_id: string;
  mode: 'live' | 'demo';
  status: string;
  contact_words: string | null;
  reply_text: string | null;
  extras: string[];
  round: number;
  send_not_before: Date | null;
  approved_by: string | null;
  telegram_messages: SentTelegramMessage[];
  /** A reminder (stage 7): since when the contact hadn't answered. */
  quiet_since: Date | null;
}

const DRAFT_COLUMNS = `d.id, d.tenant_id, d.conversation_id, d.customer_id, d.mode, d.status, d.contact_words, d.reply_text,
                       d.extras, d.round, d.send_not_before, d.approved_by, d.telegram_messages, d.quiet_since`;

/**
 * Hybrid mode (docs/agency-agent, stage 6): the AI agent's reply waits in `reply_drafts` for the team's approval.
 *
 * The turn runner hands a held reply over (`create`); its card goes to the store's Telegram chats with «Надіслати»,
 * «Переробити» and «Не надсилати». A tap or a reply to the card only changes the draft's row and sets the
 * conversation's reply timer: the channel's poller then asks `next` what to do (send the approved draft, run the
 * rework, wait), so every send and every turn still goes through the conversation's lease. Each change of state is
 * one guarded UPDATE, and the card is rewritten in place to say where the draft is.
 */
@Injectable()
export class ReplyDraftsService implements OnModuleInit {
  private readonly logger = new Logger(ReplyDraftsService.name);
  /** An in-memory guard against overlapping checks: production is a single replica. */
  private checking = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly telegram: TelegramService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.telegram.onCallback('rd', (data, chatId, tap) => this.onTap(data, chatId, tap));
    this.telegram.onReply((reply) => this.onReply(reply));
  }

  // ─── The turn runner ───────────────────────────────────────────

  /**
   * Keep a held reply and show it to the team. Any draft still open in the conversation closes in the same
   * transaction: the one being reworked is replaced, another is stale (the contact wrote again). Null when the
   * rework's draft is no longer waiting for it (the team tapped «Не надсилати» meanwhile): nothing is kept.
   */
  async create(input: DraftInput): Promise<CreatedDraft | null> {
    const replaces = input.replacesId ?? null;
    const made = await this.dataSource.transaction(async (m: EntityManager) => {
      if (replaces) {
        const [waiting]: Array<{ id: string }> = await m.query(
          `SELECT id FROM reply_drafts WHERE id = $1 AND tenant_id = $2 AND status = 'rework' FOR UPDATE`,
          [replaces, input.tenantId],
        );
        if (!waiting) return null;
      }
      const closed = returnedRows<DraftRow & { was: string }>(
        await m.query(
          `WITH open AS (SELECT id, status FROM reply_drafts WHERE conversation_id = $1 AND status IN ${OPEN} FOR UPDATE)
           UPDATE reply_drafts d
              SET status = CASE WHEN d.id = $2::uuid THEN 'replaced' WHEN open.status = 'sending' THEN 'sent' ELSE 'stale' END,
                  close_reason = CASE WHEN d.id = $2::uuid THEN NULL WHEN open.status = 'sending' THEN 'overtaken' ELSE 'contact_wrote' END,
                  closed_at = now(), outcome = NULL, updated_at = now()
             FROM open
            WHERE d.id = open.id
            RETURNING ${DRAFT_COLUMNS}, open.status AS was`,
          [input.conversationId, replaces],
        ),
      );
      const replaced = closed.find((row) => row.id === replaces) ?? null;
      const [row]: Array<{ id: string; round: number; send_not_before: Date | null }> = await m.query(
        `INSERT INTO reply_drafts
           (tenant_id, conversation_id, customer_id, mode, status, contact_words, reply_text, extras, outcome,
            replaces_id, round, turn_started_at, send_not_before, trace_id, quiet_since)
         VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11,
                 COALESCE($12::timestamptz,
                          (SELECT min(m.created_at) FROM messages m
                            WHERE m.conversation_id = $2 AND m.role = 'user'
                              AND m.created_at > COALESCE((SELECT max(a.created_at) FROM messages a
                                                            WHERE a.conversation_id = $2 AND a.role IN ('assistant', 'manager')
                                                              AND a.delivery_status IS DISTINCT FROM 'failed'), '-infinity'))
                          + make_interval(secs => $13::int)),
                 $14, $15)
         RETURNING id, round, send_not_before`,
        [
          input.tenantId,
          input.conversationId,
          input.customerId,
          input.mode,
          input.contactWords,
          input.reply,
          JSON.stringify(input.extras),
          JSON.stringify(input.outcome),
          replaces,
          replaced ? replaced.round + 1 : 0,
          input.turnStartedAt,
          // A rework keeps the time its draft was promised for; a new draft draws its own.
          replaced?.send_not_before ?? null,
          input.delaySeconds,
          input.traceId,
          input.quietSince ?? null,
        ],
      );
      return { row, closed, replaced };
    });
    if (!made) return null;

    const copy: DraftCopy = {
      contact: await this.contact(input.customerId),
      contactWords: input.contactWords,
      reply: input.reply,
      extras: input.extras,
      round: made.row.round,
      quietSince: input.quietSince ? await this.quietLabel(input.tenantId, input.quietSince) : null,
    };
    const link = this.conversationLink(input.conversationId);
    const card = cutMessage(cardText(copy, { is: 'pending' }, link));
    if (input.mode === 'live') {
      for (const old of made.closed) {
        if (old.was === 'sending') continue;
        void this.show(old, old.id === replaces ? { is: 'replaced' } : { is: 'stale', reason: 'contact_wrote' });
      }
      // The rework arrives under the card it replaces, so the thread reads top to bottom.
      void this.post(made.row.id, input.tenantId, card, made.replaced?.telegram_messages ?? []);
    }
    return { id: made.row.id, round: made.row.round, card };
  }

  /** The draft a rework replaces and everything the team said about this reply, oldest first. Null: no such draft. */
  async revision(tenantId: string, draftId: string): Promise<Revision | null> {
    const rows: Array<{ id: string; round: number; feedback: string | null; reply_text: string | null }> = await this.dataSource.query(
      `WITH RECURSIVE chain AS (
         SELECT id, replaces_id, round, feedback, reply_text FROM reply_drafts WHERE id = $1 AND tenant_id = $2
         UNION ALL
         SELECT d.id, d.replaces_id, d.round, d.feedback, d.reply_text FROM reply_drafts d JOIN chain c ON d.id = c.replaces_id
       )
       SELECT id, round, feedback, reply_text FROM chain ORDER BY round`,
      [draftId, tenantId],
    );
    const last = rows[rows.length - 1];
    if (!last) return null;
    return {
      reply: last.reply_text ?? '',
      feedback: rows.flatMap((r) => (r.feedback?.trim() ? [r.feedback.trim()] : [])),
      round: last.round,
      chain: rows.map((r) => r.id),
    };
  }

  /**
   * What the team said about the agent's earlier drafts in this conversation, oldest first: it still holds for every
   * later reply here (what not to ask, the tone, the facts it gave), not only for the draft it was written on. `except`:
   * the drafts of the reply being reworked, whose feedback the turn gets as the rework's own.
   */
  async earlierFeedback(tenantId: string, conversationId: string, except: string[] = []): Promise<string[]> {
    const rows: Array<{ feedback: string }> = await this.dataSource.query(
      `SELECT feedback FROM reply_drafts
        WHERE tenant_id = $1 AND conversation_id = $2 AND feedback IS NOT NULL AND btrim(feedback) <> ''
          AND NOT (id = ANY($3::uuid[]))
        ORDER BY created_at DESC
        LIMIT $4`,
      [tenantId, conversationId, except, EARLIER_FEEDBACK_MAX],
    );
    return rows.map((r) => r.feedback.trim()).reverse();
  }

  /**
   * Take an approved draft for sending: only one caller gets it, only once its time has come, and never after the
   * contact wrote again. Null otherwise.
   */
  async claimForSend(tenantId: string, draftId: string): Promise<ClaimedDraft | null> {
    const [row] = returnedRows<{
      id: string;
      mode: 'live' | 'demo';
      outcome: Record<string, unknown> | null;
      approved_by: string | null;
      round: number;
      trace_id: string | null;
    }>(
      await this.dataSource.query(
        `UPDATE reply_drafts d SET status = 'sending', updated_at = now()
          WHERE d.id = $1 AND d.tenant_id = $2 AND d.status = 'approved'
            AND (d.send_not_before IS NULL OR d.send_not_before <= now())
            AND NOT ${NEWER_INBOUND}
          RETURNING d.id, d.mode, d.outcome, d.approved_by, d.round, d.trace_id`,
        [draftId, tenantId],
      ),
    );
    if (!row?.outcome) return null;
    return { id: row.id, mode: row.mode, outcome: row.outcome, approvedBy: row.approved_by, round: row.round, traceId: row.trace_id };
  }

  /**
   * How the send of a claimed draft ended: `sent`; `partly` (the store was paused after part of it had gone out);
   * `failed` (Instagram refused it, or committing it failed: the conversation went to a manager); `paused` (the store
   * was paused before anything went); `manager` (a manager took the chat before anything was committed); `mode` (the
   * store may no longer send: its permission, profile or subscription, or the conversation ended).
   */
  async delivered(
    tenantId: string,
    draftId: string,
    how: 'sent' | 'partly' | 'failed' | 'paused' | 'manager' | 'mode',
  ): Promise<void> {
    // `partly`: the store was paused mid-send, after part of the reply had reached the contact.
    const status = how === 'sent' || how === 'partly' ? 'sent' : how === 'failed' ? 'failed' : 'cancelled';
    const reason = status === 'cancelled' ? how : how === 'partly' ? 'partly' : null;
    const [row] = returnedRows<DraftRow>(
      await this.dataSource.query(
        `UPDATE reply_drafts d
            SET status = $3, close_reason = $4, sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE NULL END,
                closed_at = now(), outcome = NULL, updated_at = now()
          WHERE d.id = $1 AND d.tenant_id = $2 AND d.status = 'sending'
          RETURNING ${DRAFT_COLUMNS}`,
        [draftId, tenantId, status, reason],
      ),
    );
    if (!row || row.mode !== 'live') return;
    const state: CardState =
      how === 'sent'
        ? { is: 'sent', by: row.approved_by, at: clockTime(new Date(), await this.timezone(tenantId)) }
        : how === 'partly'
          ? { is: 'partly' }
          : how === 'failed'
            ? { is: 'failed' }
            : { is: 'cancelled', reason: how };
    await this.show(row, state);
  }

  /** A rework that ended without a reply to approve (the agent stayed silent, asked the team, or handed off). */
  async reworkEnded(tenantId: string, draftId: string, into: 'silence' | 'question' | 'handoff'): Promise<void> {
    const [row] = returnedRows<DraftRow>(
      await this.dataSource.query(
        `UPDATE reply_drafts d
            SET status = 'replaced', close_reason = 'no_reply', closed_at = now(), outcome = NULL, updated_at = now()
          WHERE d.id = $1 AND d.tenant_id = $2 AND d.status = 'rework'
          RETURNING ${DRAFT_COLUMNS}`,
        [draftId, tenantId],
      ),
    );
    if (row?.mode === 'live') await this.show(row, { is: 'reworked', into });
  }

  // ─── The channel ───────────────────────────────────────────────

  /** What to do for a conversation whose reply timer came due, in a store in hybrid mode. */
  async next(tenantId: string, conversationId: string): Promise<NextStep> {
    const [draft]: Array<{
      id: string;
      status: string;
      send_not_before: Date | null;
      due: boolean;
      newer: boolean;
      answered: boolean;
    }> = await this.dataSource.query(
      `SELECT d.id, d.status, d.send_not_before,
              (d.send_not_before IS NULL OR d.send_not_before <= now()) AS due,
              ${NEWER_INBOUND} AS newer,
              EXISTS (SELECT 1 FROM team_questions q
                       WHERE q.conversation_id = d.conversation_id AND q.status = 'answered' AND q.relayed_at IS NULL
                         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
                                           CASE WHEN jsonb_typeof(d.outcome -> 'relaying') = 'array'
                                                THEN d.outcome -> 'relaying' ELSE '[]'::jsonb END) r
                                          WHERE r ->> 'id' = q.id::text)) AS answered
         FROM reply_drafts d
        WHERE d.conversation_id = $1 AND d.tenant_id = $2 AND d.status IN ${OPEN}
        ORDER BY d.created_at DESC LIMIT 1`,
      [conversationId, tenantId],
    );
    if (!draft) return { do: 'run' };
    // Its send is under way: nothing else starts in the conversation until it ends.
    if (draft.status === 'sending') return { do: 'wait', until: new Date(Date.now() + 5000) };
    // A rework reads the whole conversation again, the new messages and answers with it.
    if (draft.status === 'rework') return { do: 'revise', draftId: draft.id };
    // The contact wrote after it, or the team answered a question whose answer it doesn't carry (by the questions
    // the draft passes on, not by time: an answer may land while the turn that drafted it was still running).
    if (draft.newer || draft.answered) {
      await this.close(tenantId, draft.id, 'stale', draft.newer ? 'contact_wrote' : 'team_answered');
      return { do: 'run' };
    }
    if (draft.status === 'approved') {
      return draft.due ? { do: 'send', draftId: draft.id } : { do: 'wait', until: new Date(draft.send_not_before as Date) };
    }
    return { do: 'idle' };
  }

  /** The conversation's open draft, if any (the simulator plays the team on it). */
  async openDraft(tenantId: string, conversationId: string): Promise<{ id: string; tenant_id: string; status: string; round: number } | null> {
    const [row]: Array<{ id: string; tenant_id: string; status: string; round: number }> = await this.dataSource.query(
      `SELECT d.id, d.tenant_id, d.status, d.round FROM reply_drafts d
        WHERE d.conversation_id = $1 AND d.tenant_id = $2 AND d.status IN ${OPEN}
        ORDER BY d.created_at DESC LIMIT 1`,
      [conversationId, tenantId],
    );
    return row ?? null;
  }

  /**
   * The contact wrote again: a draft waiting or approved no longer answers them, and the next turn drafts a new one.
   * By the contact, not the conversation: after the idle cut-off their message opens a new conversation, and the
   * draft left in the old one must not go out either.
   */
  async contactWrote(tenantId: string, conversationId: string): Promise<void> {
    await this.closeOpen(
      `d.tenant_id = $2 AND d.status IN ('pending', 'approved')
        AND d.customer_id = (SELECT c.customer_id FROM conversations c WHERE c.id = $1 AND c.tenant_id = $2)`,
      [conversationId, tenantId],
      'stale',
      'contact_wrote',
    );
  }

  /**
   * A draft that can't go on: the rework's turn was turned down (a manager took the chat in the admin, the store was
   * paused, the subscription lapsed). Closed, so it doesn't wait for a rework that never comes.
   */
  async cancel(tenantId: string, draftId: string, reason: 'manager' | 'paused' | 'mode'): Promise<void> {
    await this.closeOpen(
      `d.id = $1 AND d.tenant_id = $2 AND d.status IN ('pending', 'approved', 'rework')`,
      [draftId, tenantId],
      'cancelled',
      reason,
    );
  }

  /** A manager wrote in the Direct: they answered themselves, the draft is dropped. */
  async managerWrote(tenantId: string, conversationId: string): Promise<void> {
    await this.closeOpen(
      `d.conversation_id = $1 AND d.tenant_id = $2 AND d.status IN ('pending', 'approved', 'rework')`,
      [conversationId, tenantId],
      'cancelled',
      'manager',
    );
  }

  /** The store was paused («/stop», or in the admin) or left hybrid mode: nothing held goes out. */
  async cancelForStore(tenantId: string, reason: 'paused' | 'mode'): Promise<number> {
    return this.closeOpen(`d.tenant_id = $1 AND d.status IN ('pending', 'approved', 'rework')`, [tenantId], 'cancelled', reason);
  }

  // ─── Telegram: the taps and the feedback ───────────────────────

  /** «Надіслати», «Переробити» or «Не надсилати» under a card, from a chat the draft's store connected. */
  async onTap(data: string, chatId: string, tap: TelegramTap): Promise<TapOutcome> {
    const match = TAP.exec(data);
    if (!match) return null;
    const draft = await this.byId(match[2]);
    if (!draft) return { toast: tapToast.gone };
    if (!(await this.telegram.chatIdsFor(draft.tenant_id)).includes(chatId)) {
      this.logger.warn(`Draft tap ${data} from chat ${chatId}, which tenant ${draft.tenant_id} didn't connect`);
      return null;
    }
    const action = match[1].toLowerCase();
    if (action === 'r') return { toast: await this.askWhatToChange(draft, chatId, tap) };
    return action === 'a' ? this.approve(draft, tap.by) : this.skip(draft, tap.by);
  }

  /**
   * «Переробити»: ask under the card what to change, with the reply box of whoever tapped already open. Their reply to
   * the question is feedback on the draft, like one to the card or its reminder (`onReply`). Returns the toast.
   */
  private async askWhatToChange(draft: DraftRow, chatId: string, tap: TelegramTap): Promise<string> {
    if (draft.status !== 'pending') return this.closedToast(draft.status);
    if (draft.round >= MAX_REWORKS) return feedbackAnswer.limit;
    if (tap.messageId == null) return tapToast.howToRework;
    const person = tap.userId != null && tap.by ? { id: tap.userId, name: tap.by } : null;
    const asked = await this.telegram.askInReply({ chatId, messageId: tap.messageId }, reworkQuestion(tap.by), person);
    if (!asked) return tapToast.howToRework;
    await this.rememberAsked(draft.id, [asked]);
    return tapToast.whatToChange;
  }

  /** Messages about a draft besides its card (a reminder, «що змінити?»): a reply to one is feedback on the draft. */
  private async rememberAsked(draftId: string, messages: SentTelegramMessage[]): Promise<void> {
    await this.dataSource.query(`UPDATE reply_drafts SET reminder_messages = reminder_messages || $2::jsonb WHERE id = $1`, [
      draftId,
      JSON.stringify(messages),
    ]);
  }

  /**
   * Approve a waiting draft: it goes once the store's reply delay has passed, at once if it already has. Refused
   * when the contact wrote meanwhile (a new draft is on its way) or the store is no longer in hybrid mode.
   */
  async approve(draft: Pick<DraftRow, 'id' | 'tenant_id'>, by: string | null): Promise<{ toast: string }> {
    const [row] = returnedRows<DraftRow & { waits: boolean }>(
      await this.dataSource.query(
        `UPDATE reply_drafts d SET status = 'approved', approved_at = now(), approved_by = $2, updated_at = now()
          WHERE d.id = $1 AND d.status = 'pending' AND NOT ${NEWER_INBOUND}
            AND (d.mode = 'demo' OR EXISTS (SELECT 1 FROM store_configs sc
                                             WHERE sc.tenant_id = d.tenant_id AND sc.operating_mode = 'hybrid'))
          RETURNING ${DRAFT_COLUMNS}, (d.send_not_before IS NOT NULL AND d.send_not_before > now()) AS waits`,
        [draft.id, by],
      ),
    );
    if (!row) return { toast: await this.whyNot(draft.id, draft.tenant_id) };
    if (row.mode === 'live') {
      await this.dataSource.query(
        `UPDATE conversations SET reply_due_at = greatest(now(), $2::timestamptz) WHERE id = $1`,
        [row.conversation_id, row.send_not_before ?? new Date()],
      );
      const at = row.waits && row.send_not_before ? clockTime(new Date(row.send_not_before), await this.timezone(row.tenant_id)) : null;
      await this.show(row, { is: 'approved', by, at });
    }
    return { toast: tapToast.approved };
  }

  /** «Не надсилати»: the draft closes and nothing goes out; the agent answers the contact's next message. */
  async skip(draft: Pick<DraftRow, 'id' | 'tenant_id'>, by: string | null): Promise<{ toast: string }> {
    const [row] = returnedRows<DraftRow & { turn_started_at: Date }>(
      await this.dataSource.query(
        `UPDATE reply_drafts d
            SET status = 'skipped', close_reason = 'team', closed_at = now(), outcome = NULL, updated_at = now()
          WHERE d.id = $1 AND d.status IN ('pending', 'approved', 'rework')
          RETURNING ${DRAFT_COLUMNS}, d.turn_started_at`,
        [draft.id],
      ),
    );
    if (!row) return { toast: await this.whyNot(draft.id, draft.tenant_id) };
    if (row.mode === 'live') {
      // The timer an approval or a feedback set would otherwise start a turn that drafts the same reply again. A
      // message the contact wrote since the draft keeps its timer, and so does a team answer not yet passed on: each
      // still gets its turn.
      await this.dataSource.query(
        `UPDATE conversations c SET reply_due_at = NULL
          WHERE c.id = $1
            AND NOT EXISTS (SELECT 1 FROM messages m
                             WHERE m.conversation_id = c.id AND m.role = 'user' AND m.created_at > $2::timestamptz)
            AND NOT EXISTS (SELECT 1 FROM team_questions q
                             WHERE q.conversation_id = c.id AND q.status = 'answered' AND q.relayed_at IS NULL)`,
        [row.conversation_id, row.turn_started_at],
      );
      await this.show(row, { is: 'skipped', by });
    }
    return { toast: tapToast.skipped };
  }

  /**
   * A plain reply to a card (or to its reminder, or to «що змінити?»), from a chat the draft's store connected: the team's words on what to
   * change. The draft waits for its rework, which the conversation's next turn writes. Null: the replied-to message
   * isn't a draft's, so the reply is nobody's.
   */
  async onReply(reply: TelegramReply): Promise<{ answer: string | null } | null> {
    const stores = (await this.telegram.tenantsOfChat(reply.chatId)).map((s) => s.tenantId);
    if (stores.length === 0) return null;
    const message = JSON.stringify([{ chatId: reply.chatId, messageId: reply.replyToMessageId }]);
    const [draft]: DraftRow[] = await this.dataSource.query(
      `SELECT ${DRAFT_COLUMNS} FROM reply_drafts d
        WHERE d.tenant_id = ANY($1::uuid[]) AND (d.telegram_messages @> $2::jsonb OR d.reminder_messages @> $2::jsonb)
        ORDER BY d.created_at DESC LIMIT 1`,
      [stores, message],
    );
    if (!draft) return null;
    return { answer: await this.feedback(draft, reply.text, reply.by) };
  }

  /** Record the team's feedback on a draft and start its rework. Returns the bot's answer. */
  async feedback(draft: Pick<DraftRow, 'id' | 'status' | 'round'>, words: string, by: string | null): Promise<string> {
    if (draft.status === 'rework') return feedbackAnswer.reworking;
    if (draft.status === 'sending' || draft.status === 'sent') return feedbackAnswer.sent;
    if (draft.status !== 'pending' && draft.status !== 'approved') return feedbackAnswer.gone;
    if (draft.round >= MAX_REWORKS) return feedbackAnswer.limit;
    const text = words.trim().slice(0, FEEDBACK_MAX);
    const [row] = returnedRows<DraftRow>(
      await this.dataSource.query(
        `UPDATE reply_drafts d SET status = 'rework', feedback = $2, feedback_by = $3, updated_at = now()
          WHERE d.id = $1 AND d.status IN ('pending', 'approved')
            AND (d.mode = 'demo' OR EXISTS (SELECT 1 FROM store_configs sc
                                             WHERE sc.tenant_id = d.tenant_id AND sc.operating_mode = 'hybrid'))
          RETURNING ${DRAFT_COLUMNS}`,
        [draft.id, text, by],
      ),
    );
    if (!row) return feedbackAnswer.gone;
    if (row.mode === 'live') {
      await this.dataSource.query(`UPDATE conversations SET reply_due_at = now() WHERE id = $1`, [row.conversation_id]);
      await this.show(row, { is: 'rework', by, feedback: text });
    }
    // The agent keeps feedback for the rest of this conversation, never for the store: asked to remember it for every
    // conversation, the bot says so and where the owner changes that.
    if (!asksToRemember(text)) return feedbackAnswer.accepted;
    const admin = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    return feedbackAnswer.rememberHere(admin ? `${admin}/settings` : null);
  }

  // ─── No decision ───────────────────────────────────────────────

  /**
   * Every 10 minutes: a card no chat got is posted again; a draft is offered again after an hour, and four hours
   * before Instagram's window closes; past the window it expires; one lost mid-send is closed; and the drafts of a
   * store that left hybrid mode are cancelled.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick(): Promise<void> {
    if (!this.config.get<boolean>('replyDrafts.workerEnabled') || this.checking) return;
    this.checking = true;
    try {
      await this.checkOpen();
    } catch (err) {
      this.logger.error(`The reply drafts check failed: ${(err as Error).message}`);
    } finally {
      this.checking = false;
    }
  }

  async checkOpen(): Promise<void> {
    await this.cancelOutsideHybrid();
    await this.expireDue();
    await this.failStuck();
    await this.rearmLost();
    await this.repostUndelivered();
    await this.remind('reminded_at', `d.created_at < now() - make_interval(mins => ${REMIND_AFTER_MINUTES})`, (row) =>
      row.quiet_since ? reminderText.earlyFollowUp : reminderText.early,
    );
    const hoursLeft = WINDOW_HOURS - LATE_REMIND_AFTER_HOURS;
    await this.remind('late_reminded_at', `${LAST_SAID} < now() - make_interval(hours => ${LATE_REMIND_AFTER_HOURS})`, (row) =>
      row.quiet_since ? reminderText.lateFollowUp(hoursLeft) : reminderText.late(hoursLeft),
    );
  }

  private async cancelOutsideHybrid(): Promise<void> {
    const stores: Array<{ tenant_id: string; operating_mode: string }> = await this.dataSource.query(
      `SELECT DISTINCT d.tenant_id, sc.operating_mode
         FROM reply_drafts d JOIN store_configs sc ON sc.tenant_id = d.tenant_id
        WHERE d.mode = 'live' AND d.status IN ('pending', 'approved', 'rework') AND sc.operating_mode <> 'hybrid'`,
    );
    for (const store of stores) await this.cancelForStore(store.tenant_id, store.operating_mode === 'paused' ? 'paused' : 'mode');
  }

  private async expireDue(): Promise<void> {
    const rows = returnedRows<DraftRow>(
      await this.dataSource.query(
        `UPDATE reply_drafts d
            SET status = 'expired', closed_at = now(), outcome = NULL, updated_at = now()
          WHERE d.mode = 'live' AND d.status IN ('pending', 'approved', 'rework')
            AND ${LAST_SAID} < now() - make_interval(hours => ${WINDOW_HOURS})
          RETURNING ${DRAFT_COLUMNS}`,
      ),
    );
    for (const row of rows) await this.show(row, { is: 'expired' });
  }

  private async failStuck(): Promise<void> {
    const rows = returnedRows<DraftRow>(
      await this.dataSource.query(
        `UPDATE reply_drafts d
            SET status = 'failed', close_reason = 'stuck', closed_at = now(), outcome = NULL, updated_at = now()
          WHERE d.status = 'sending' AND d.updated_at < now() - make_interval(mins => ${STUCK_SENDING_MINUTES})
          RETURNING ${DRAFT_COLUMNS}`,
      ),
    );
    for (const row of rows) if (row.mode === 'live') await this.show(row, { is: 'failed' });
  }

  /**
   * A draft waiting for its rework, or approved and due, whose conversation has no reply timer: the one a tap set was
   * claimed by a turn that never finished (a restart, a crash). The timer is set again, so the poller picks it up.
   * Not while a turn holds the conversation, and only once the draft has been still for two minutes.
   */
  private async rearmLost(): Promise<void> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE conversations c SET reply_due_at = now()
          WHERE c.reply_due_at IS NULL AND (c.processing_until IS NULL OR c.processing_until < now())
            AND EXISTS (SELECT 1 FROM reply_drafts d
                         WHERE d.conversation_id = c.id AND d.mode = 'live'
                           AND d.updated_at < now() - interval '2 minutes'
                           AND (d.status = 'rework'
                                OR (d.status = 'approved' AND (d.send_not_before IS NULL OR d.send_not_before <= now()))))
          RETURNING c.id`,
      ),
    );
    if (rows.length > 0) this.logger.warn(`Re-armed ${rows.length} conversation(s) whose draft had lost its timer`);
  }

  /** A card that reached no chat (Telegram was down, or the process stopped before it went). */
  private async repostUndelivered(): Promise<void> {
    if (!this.telegram.configured()) return;
    const rows: DraftRow[] = await this.dataSource.query(
      `SELECT ${DRAFT_COLUMNS} FROM reply_drafts d
        WHERE d.mode = 'live' AND d.status = 'pending' AND d.telegram_messages = '[]'::jsonb
          AND d.created_at < now() - interval '2 minutes'
        LIMIT 50`,
    );
    for (const row of rows) {
      const text = cutMessage(cardText(await this.copyOf(row), { is: 'pending' }, this.conversationLink(row.conversation_id)));
      await this.post(row.id, row.tenant_id, text, []);
    }
  }

  /** One reminder of a kind per draft, claimed in one UPDATE, sent as a reply to the card. */
  private async remind(column: 'reminded_at' | 'late_reminded_at', due: string, text: (row: DraftRow) => string): Promise<void> {
    const rows = returnedRows<DraftRow>(
      await this.dataSource.query(
        `UPDATE reply_drafts d SET ${column} = now(), updated_at = now()
          WHERE d.mode = 'live' AND d.status = 'pending' AND d.${column} IS NULL
            AND d.telegram_messages <> '[]'::jsonb AND ${due}
          RETURNING ${DRAFT_COLUMNS}`,
      ),
    );
    for (const row of rows) {
      const sent = await this.telegram.replyIn(row.telegram_messages, text(row));
      if (sent.length > 0) await this.rememberAsked(row.id, sent);
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────

  private async close(tenantId: string, draftId: string, status: 'stale' | 'cancelled', reason: string): Promise<void> {
    await this.closeOpen(`d.id = $1 AND d.tenant_id = $2 AND d.status IN ('pending', 'approved')`, [draftId, tenantId], status, reason);
  }

  /** Close the drafts a condition picks, and say so on their cards. Returns how many. */
  private async closeOpen(where: string, params: unknown[], status: 'stale' | 'cancelled', reason: string): Promise<number> {
    const rows = returnedRows<DraftRow>(
      await this.dataSource.query(
        `UPDATE reply_drafts d
            SET status = $${params.length + 1}, close_reason = $${params.length + 2}, closed_at = now(), outcome = NULL,
                updated_at = now()
          WHERE ${where}
          RETURNING ${DRAFT_COLUMNS}`,
        [...params, status, reason],
      ),
    );
    const state: CardState =
      status === 'stale'
        ? { is: 'stale', reason: reason === 'team_answered' ? 'team_answered' : 'contact_wrote' }
        : { is: 'cancelled', reason: reason === 'manager' ? 'manager' : reason === 'paused' ? 'paused' : 'mode' };
    for (const row of rows) if (row.mode === 'live') void this.show(row, state);
    return rows.length;
  }

  /** Why a tap did nothing, in a toast. A draft whose store left hybrid mode is cancelled on the way. */
  private async whyNot(draftId: string, tenantId: string): Promise<string> {
    const [row]: Array<{ status: string; newer: boolean; hybrid: boolean }> = await this.dataSource.query(
      `SELECT d.status, ${NEWER_INBOUND} AS newer,
              EXISTS (SELECT 1 FROM store_configs sc WHERE sc.tenant_id = d.tenant_id AND sc.operating_mode = 'hybrid') AS hybrid
         FROM reply_drafts d WHERE d.id = $1 AND d.tenant_id = $2`,
      [draftId, tenantId],
    );
    if (!row) return tapToast.gone;
    if (row.status === 'pending' && row.newer) return tapToast.contactWrote;
    if (row.status === 'pending' && !row.hybrid) {
      await this.cancelForStore(tenantId, 'mode');
      return tapToast.notHybrid;
    }
    return this.closedToast(row.status);
  }

  private closedToast(status: string): string {
    if (status === 'approved') return tapToast.alreadyApproved;
    if (status === 'sending' || status === 'sent') return tapToast.alreadySent;
    if (status === 'rework') return tapToast.reworking;
    return tapToast.gone;
  }

  private async byId(id: string): Promise<DraftRow | null> {
    const [row]: DraftRow[] = await this.dataSource.query(`SELECT ${DRAFT_COLUMNS} FROM reply_drafts d WHERE d.id = $1`, [id]);
    return row ?? null;
  }

  /** Rewrite a draft's card in every chat to say where the draft is now. Never throws. */
  private async show(row: DraftRow, state: CardState): Promise<void> {
    try {
      if (row.telegram_messages.length === 0) return;
      const text = cutMessage(cardText(await this.copyOf(row), state, this.conversationLink(row.conversation_id)));
      await this.telegram.editMessages(row.telegram_messages, text, cardButtons(row.id, state));
    } catch (err) {
      this.logger.warn(`Updating the card of draft ${row.id} failed: ${(err as Error).message}`);
    }
  }

  /** Post a card to the store's chats (under the cards it replaces, when given) and remember where it went. */
  private async post(draftId: string, tenantId: string, text: string, under: SentTelegramMessage[]): Promise<void> {
    try {
      const buttons = cardButtons(draftId, { is: 'pending' });
      const sent =
        under.length > 0 ? await this.telegram.replyIn(under, text, buttons) : await this.telegram.postToTenant(tenantId, text, buttons);
      if (sent.length === 0) return;
      const [row] = returnedRows<DraftRow & { close_reason: string | null }>(
        await this.dataSource.query(
          `UPDATE reply_drafts d SET telegram_messages = d.telegram_messages || $2::jsonb, updated_at = now()
            WHERE d.id = $1
            RETURNING ${DRAFT_COLUMNS}, d.close_reason`,
          [draftId, JSON.stringify(sent)],
        ),
      );
      // The draft closed while its card was on the way (the contact wrote, a manager answered): the card that just
      // arrived would still offer its buttons, so it is rewritten at once.
      const closed = row ? closedState(row.status, row.close_reason) : null;
      if (row && closed) await this.show(row, closed);
    } catch (err) {
      this.logger.error(`Posting the card of draft ${draftId} failed: ${(err as Error).message}`);
    }
  }

  private async copyOf(row: DraftRow): Promise<DraftCopy> {
    return {
      contact: await this.contact(row.customer_id),
      contactWords: row.contact_words ?? '',
      reply: row.reply_text ?? '',
      extras: Array.isArray(row.extras) ? row.extras : [],
      round: row.round,
      quietSince: row.quiet_since ? await this.quietLabel(row.tenant_id, new Date(row.quiet_since)) : null,
    };
  }

  /** Since when the contact hasn't answered a reminder's conversation, in the store's timezone. */
  private async quietLabel(tenantId: string, at: Date): Promise<string> {
    return sinceLabel(at, await this.timezone(tenantId));
  }

  private async contact(customerId: string): Promise<{ fullName: string | null; username: string | null }> {
    const [row]: Array<{ full_name: string | null; username: string | null }> = await this.dataSource.query(
      `SELECT full_name, username FROM customers WHERE id = $1`,
      [customerId],
    );
    return { fullName: row?.full_name ?? null, username: row?.username ?? null };
  }

  private async timezone(tenantId: string): Promise<string> {
    const [row]: Array<{ timezone: string | null }> = await this.dataSource.query(`SELECT timezone FROM tenants WHERE id = $1`, [tenantId]);
    return row?.timezone || 'Europe/Kyiv';
  }

  private conversationLink(conversationId: string): string | null {
    const admin = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    return admin ? `${admin}/conversations/${conversationId}` : null;
  }
}
