import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { ConversationStatus, MessageRole } from '@direct-mate/shared';
import { returnedRows } from '../../common/db';
import { profileRunner } from '../agent/profiles/agent-profile';
import { usernameKey } from '../conversations/engagement/engagement-rules';
import { TeamDeliveryAlerts } from '../notifications/team-delivery-alerts.service';
import {
  TelegramService,
  type SentTelegramMessage,
  type TelegramCommand,
  type TelegramReply,
} from '../notifications/telegram.service';
import type { TeamFactScope } from './entities/team-fact.entity';
import type { TeamQuestionAbout, TeamQuestionMessage, TeamQuestionStatus } from './entities/team-question.entity';
import { leadingNumber, namesContact, scopeFor, type ContactIdentity } from './team-answer-rules';
import { TeamMessageReader, type ReaderQuestion, type TeamReading } from './team-message-reader';
import { appendFact, parseFactLines, removeFact, replaceFact } from './notes-facts';
import {
  answerLines,
  contactLabel,
  earlyReminderText,
  expiredText,
  forgotLine,
  keptLine,
  listText,
  noticeText,
  NOTHING_DONE,
  NOTHING_OPEN_TEXT,
  PROCESSING_FAILED_TEXT,
  questionText,
  READ_FAILED_TEXT,
  reminderText,
  SEVERAL_STORES_TEXT,
  unclearText,
  USAGE_TEXT,
  PLAIN_REPLY_HINT,
  whichQuestionText,
  type QuestionCopy,
} from './team-questions-text';

/** Questions one conversation may send the team per rolling day. */
export const MAX_QUESTIONS_PER_CONVERSATION_PER_DAY = 3;
/** Questions one store's agent may send its team per rolling day (live ones: demo questions go nowhere). */
export const MAX_QUESTIONS_PER_STORE_PER_DAY = 30;
/** Messages about a current client (`tell_team`, stage 3e) one conversation may send the team per rolling day. */
export const MAX_NOTICES_PER_CONVERSATION_PER_DAY = 5;
/** Such messages one store's agent may send its team per rolling day (live ones). */
export const MAX_NOTICES_PER_STORE_PER_DAY = 50;
/** Instagram lets a business answer within 24 hours of the contact's last message. */
export const WINDOW_HOURS = 24;
/** The one reminder: 4 hours before the window closes. */
export const REMIND_AFTER_HOURS = 20;
/** The check is silent (stage 3f): the contact has had nothing, so the team is reminded once an hour after the question. */
export const EARLY_REMIND_AFTER_MINUTES = 60;
/** A lead's facts in its turn context: the newest. (Store-wide answers are lines in the notes, read with them.) */
const CONTACT_FACTS_IN_CONTEXT = 20;
/** Facts the reader is shown, to forget or move them by number. */
const FACTS_FOR_READER = 150;
const MAX_KEPT_PER_MESSAGE = 5;
const FACT_CHARS = 300;
const ANSWER_CHARS = 1000;

/** The bot's command menu: Telegram suggests it as one types «/». */
export const ANSWER_COMMAND = { command: 'answer', description: 'Відповісти на питання AI-агента' };

/** Whose turn: the agent and the runner always pass all three, so a question can't cross stores or conversations. */
export interface TeamScope {
  tenantId: string;
  conversationId: string;
  customerId: string;
}

/** What the agent needs this turn: its open question, the team's answers to pass on, and what it keeps. */
export interface TeamTurnState {
  open: { number: number; about: TeamQuestionAbout; question: string } | null;
  /** Answered and not yet passed on to the contact. */
  answers: Array<{ id: string; number: number; question: string; answer: string }>;
  /**
   * This contact's facts, from any of their conversations, with when each was kept: «монтаж буде готовий завтра» is
   * read against that day, not today.
   */
  contactFacts: Array<{ text: string; keptAt: Date }>;
}

/** Whether `ask_team` may ask now, and why not. */
export type AskCheck = { ok: true } | { ok: false; reason: 'open'; number: number } | { ok: false; reason: 'conversation_limit' | 'store_limit' };

export interface AskInput extends TeamScope {
  about: TeamQuestionAbout;
  /** The agent's question for the team. */
  question: string;
  /** What the contact wrote since the agent's last reply, quoted for the team. */
  contactWords: string;
  /** `live` sends it to the store's Telegram chats; `demo` only records it. */
  mode: 'live' | 'demo';
}

export interface AskedQuestion {
  id: string;
  number: number;
  question: string;
  /** The Telegram message: sent in live mode, returned as it would be sent in demo mode. */
  text: string;
}

/** Whether `tell_team` may pass a message on now, and why not (stage 3e). */
export type TellCheck = { ok: true } | { ok: false; reason: 'conversation_limit' | 'store_limit' };

export interface TellInput extends TeamScope {
  /** The agent's note: what the team needs to know or do. */
  note: string;
  /** What the contact wrote since the agent's last reply, quoted for the team. */
  contactWords: string;
  /** `live` sends it to the store's Telegram chats; `demo` only records it. */
  mode: 'live' | 'demo';
}

export interface ToldNotice {
  id: string;
  note: string;
  /** The Telegram message: sent in live mode, returned as it would be sent in demo mode. */
  text: string;
}

/** The team's message: «/answer …» from a store's chat, or the simulator's `teamAnswer`. */
export interface TeamMessageInput {
  tenantId: string;
  /** What the team wrote after /answer. */
  text: string;
  /** `live`: a store's chat, the answer reaches the contact in Instagram; `demo`: the simulator, nothing leaves. */
  mode: 'live' | 'demo';
  /** The question the message replied to in Telegram: it pins the answer. */
  questionId?: string | null;
  /** The conversation the message is about, when the caller knows it (the simulator): its open question is pinned. */
  conversationId?: string | null;
}

export type TeamAnswerAction = 'answered' | 'taken' | 'facts' | 'listed' | 'asked_back' | 'late' | 'failed';

export interface TeamAnswerOutcome {
  /** The bot's answer to the team, in Ukrainian. */
  reply: string;
  action: TeamAnswerAction;
  /** The question the message answered or closed. */
  question: { id: string; number: number; conversationId: string } | null;
  /**
   * The conversation whose agent now passes the answer on: re-armed for the Instagram poller in live mode, run by the
   * caller in demo mode. Null when nothing is to be passed on.
   */
  relayConversationId: string | null;
  /** Facts this message kept (new) or moved to another scope (`moved`, an existing fact). */
  kept: Array<{ id: string; number: number; scope: TeamFactScope; text: string; moved?: boolean }>;
}

/** A kept fact, for the admin's list (`GET /team-facts`). */
export interface TeamFactListItem {
  id: string;
  number: number;
  scope: TeamFactScope;
  text: string;
  keptAt: Date;
  contact: { id: string; username: string | null; fullName: string | null } | null;
  /** The question it came from. */
  question: number | null;
}

interface QuestionRow {
  id: string;
  tenant_id: string;
  number: number;
  conversation_id: string;
  customer_id: string;
  mode: 'live' | 'demo';
  about: TeamQuestionAbout;
  question: string | null;
  contact_words: string | null;
  status: TeamQuestionStatus;
  relayed_at: Date | null;
  telegram_messages: TeamQuestionMessage[] | null;
  username: string | null;
  full_name: string | null;
}

interface FactRow {
  id: string;
  number: number;
  scope: TeamFactScope;
  customer_id: string | null;
  text: string;
  question_number: number | null;
  question_customer_id: string | null;
  username: string | null;
  full_name: string | null;
}

interface Lead {
  id: string;
  label: string;
}

const QUESTION_COLUMNS = `q.id, q.tenant_id, q.number, q.conversation_id, q.customer_id, q.mode, q.about, q.question,
  q.contact_words, q.status, q.relayed_at, q.telegram_messages, cu.username, cu.full_name`;
const QUESTIONS_FROM = `team_questions q JOIN customers cu ON cu.id = q.customer_id`;
/** The contact's last message in the question's conversation: Instagram's 24 hours run from it. */
const LAST_SAID = `(SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = q.conversation_id AND m.role = '${MessageRole.User}')`;

/**
 * One open question per conversation, and the two daily limits, checked in the same INSERT that takes the number.
 * INSERT … SELECT doesn't type its parameters from the columns, hence the casts.
 */
const INSERT_QUESTION = `
  INSERT INTO team_questions (tenant_id, number, conversation_id, customer_id, mode, about, question, contact_words)
  SELECT $1::uuid, COALESCE((SELECT max(number) FROM team_questions WHERE tenant_id = $1::uuid), 0) + 1, $2::uuid, $3::uuid,
         $4::text, $5::text, $6::text, $7::text
   WHERE NOT EXISTS (SELECT 1 FROM team_questions WHERE conversation_id = $2::uuid AND status = 'open')
     AND (SELECT count(*) FROM team_questions WHERE conversation_id = $2::uuid AND asked_at > now() - interval '1 day') < $8::int
     AND ($4::text <> 'live' OR (SELECT count(*) FROM team_questions
                                  WHERE tenant_id = $1::uuid AND mode = 'live' AND asked_at > now() - interval '1 day') < $9::int)
  RETURNING id, number`;

const ASK_CHECK = `
  SELECT (SELECT number FROM team_questions WHERE tenant_id = $1 AND conversation_id = $2 AND status = 'open' LIMIT 1) AS open_number,
         (SELECT count(*)::int FROM team_questions
           WHERE tenant_id = $1 AND conversation_id = $2 AND asked_at > now() - interval '1 day') AS conversation_today,
         (SELECT count(*)::int FROM team_questions
           WHERE tenant_id = $1 AND mode = 'live' AND asked_at > now() - interval '1 day') AS store_today`;

/**
 * A message about a current client (stage 3e), with the two daily limits checked in the same INSERT. Run under the
 * store's lock, so two conversations can't both take the store's last one.
 */
const INSERT_NOTICE = `
  INSERT INTO team_notices (tenant_id, conversation_id, customer_id, mode, text, contact_words)
  SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text
   WHERE (SELECT count(*) FROM team_notices WHERE conversation_id = $2::uuid AND created_at > now() - interval '1 day') < $7::int
     AND ($4::text <> 'live' OR (SELECT count(*) FROM team_notices
                                  WHERE tenant_id = $1::uuid AND mode = 'live' AND created_at > now() - interval '1 day') < $8::int)
  RETURNING id`;

const TELL_CHECK = `
  SELECT (SELECT count(*)::int FROM team_notices
           WHERE tenant_id = $1 AND conversation_id = $2 AND created_at > now() - interval '1 day') AS conversation_today,
         (SELECT count(*)::int FROM team_notices
           WHERE tenant_id = $1 AND mode = 'live' AND created_at > now() - interval '1 day') AS store_today`;

const cut = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

function copyOf(q: QuestionRow): QuestionCopy {
  return {
    number: q.number,
    contact: contactLabel({ fullName: q.full_name, username: q.username }),
    question: q.question,
    contactWords: q.contact_words,
  };
}

function readerQuestion(q: QuestionRow): ReaderQuestion {
  const copy = copyOf(q);
  return { number: q.number, about: q.about, question: q.question ?? '', contactWords: q.contact_words, contact: copy.contact };
}

/**
 * The agency agent asks its team (docs/agency-agent/stage-3c-plan.md). When the services sheet, the store notes and
 * the kept facts don't answer a contact, the agent's `ask_team` stages a question; the turn runner commits it here
 * (`ask`): live sends it to the store's Telegram chats, demo only records it. The team answers with one command,
 * «/answer …» (`answerCommand`), only from a chat connected to the store; one model call (`TeamMessageReader`) reads
 * which question it answers, the reply for the contact, and what to keep, for that lead or for the whole store
 * (`answerFromTeam`). The answer re-arms the agent's reply, the agent passes it on, and the runner marks it relayed.
 *
 * - Limits: one open question per conversation, 3 a day per conversation, 30 a day per store (live).
 * - No answer: one reminder 20 hours after the contact's last message, the question expires at 24 (Instagram's
 *   window) and the chat goes to a manager (`tick`, every 10 minutes, `TEAM_QUESTIONS_WORKER_ENABLED`).
 * - A manager writing in that Direct closes the question (`managerWrote`).
 * - One-way messages (stage 3e, `tell`): what a current client sent that the team must act on (edits, an approval,
 *   materials), staged by the agent's `tell_team`. Not numbered, nothing to answer; 5 a day per conversation, 50 a
 *   day per store (live).
 * - Only profiles with the runner flag `teamQuestions` (the agency) ever get here.
 */
@Injectable()
export class TeamQuestionsService implements OnModuleInit {
  private readonly logger = new Logger(TeamQuestionsService.name);
  /** An in-memory guard against overlapping checks: production is a single replica. */
  private checking = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly telegram: TelegramService,
    private readonly reader: TeamMessageReader,
    private readonly config: ConfigService,
    private readonly alerts: TeamDeliveryAlerts,
  ) {}

  /**
   * «/answer», with its line in the bot's menu (`TelegramService` registers the menu at startup), and the hint for a
   * plain reply to a question.
   */
  onModuleInit(): void {
    this.telegram.onCommand(ANSWER_COMMAND.command, (command) => this.answerCommand(command), ANSWER_COMMAND.description);
    this.telegram.onReply((reply) => this.plainReply(reply));
  }

  // ─── The agent and the runner ──────────────────────────────────

  /**
   * The conversation's open question and unrelayed answers, and this contact's facts. The store-wide answers are lines
   * in the agency's notes, which the prompt carries.
   */
  async forTurn(scope: TeamScope): Promise<TeamTurnState> {
    const [questions, contact]: [
      Array<{ id: string; number: number; about: TeamQuestionAbout; question: string | null; answer: string | null; status: TeamQuestionStatus }>,
      Array<{ text: string; kept_at: Date | string }>,
    ] = await Promise.all([
      this.dataSource.query(
        `SELECT id, number, about, question, answer, status FROM team_questions
          WHERE tenant_id = $1 AND conversation_id = $2 AND (status = 'open' OR (status = 'answered' AND relayed_at IS NULL))
          ORDER BY asked_at`,
        [scope.tenantId, scope.conversationId],
      ),
      this.dataSource.query(
        `SELECT text, kept_at FROM (SELECT number, text, kept_at FROM team_facts
                             WHERE tenant_id = $1 AND scope = 'contact' AND customer_id = $2 AND removed_at IS NULL
                               AND text IS NOT NULL
                             ORDER BY kept_at DESC LIMIT $3) f
          ORDER BY number`,
        [scope.tenantId, scope.customerId, CONTACT_FACTS_IN_CONTEXT],
      ),
    ]);
    const open = questions.find((q) => q.status === 'open');
    return {
      open: open ? { number: open.number, about: open.about, question: open.question ?? '' } : null,
      answers: questions
        .filter((q) => q.status === 'answered' && q.answer?.trim())
        .map((q) => ({ id: q.id, number: q.number, question: q.question ?? '', answer: q.answer! })),
      contactFacts: contact.map((f) => ({ text: f.text, keptAt: new Date(f.kept_at) })),
    };
  }

  /** Whether `ask_team` may ask now: no open question here, and both daily limits leave room. */
  async askCheck(scope: TeamScope): Promise<AskCheck> {
    const [row]: Array<{ open_number: number | null; conversation_today: number; store_today: number }> =
      await this.dataSource.query(ASK_CHECK, [scope.tenantId, scope.conversationId]);
    if (row?.open_number != null) return { ok: false, reason: 'open', number: row.open_number };
    if ((row?.conversation_today ?? 0) >= MAX_QUESTIONS_PER_CONVERSATION_PER_DAY) return { ok: false, reason: 'conversation_limit' };
    if ((row?.store_today ?? 0) >= MAX_QUESTIONS_PER_STORE_PER_DAY) return { ok: false, reason: 'store_limit' };
    return { ok: true };
  }

  /**
   * Records a question the agent staged, numbered for the store, and in live mode sends it to the store's Telegram
   * chats (not awaited: the message ids are stored when the sends return). Null when it couldn't be recorded: a
   * question already open here, or a daily limit reached since the tool checked.
   */
  async ask(input: AskInput): Promise<AskedQuestion | null> {
    const question = input.question.trim().slice(0, 500);
    const contactWords = input.contactWords.trim().slice(0, 1000) || null;
    const row = await this.dataSource.transaction(async (m) => {
      // The store's numbers and its daily limit, one question at a time.
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`team_questions:${input.tenantId}`]);
      const [inserted] = returnedRows<{ id: string; number: number }>(
        await m.query(INSERT_QUESTION, [
          input.tenantId,
          input.conversationId,
          input.customerId,
          input.mode,
          input.about,
          question,
          contactWords,
          MAX_QUESTIONS_PER_CONVERSATION_PER_DAY,
          MAX_QUESTIONS_PER_STORE_PER_DAY,
        ]),
      );
      return inserted ?? null;
    });
    if (!row) return null;
    const [customer]: Array<{ full_name: string | null; username: string | null }> = await this.dataSource.query(
      `SELECT full_name, username FROM customers WHERE id = $1 AND tenant_id = $2`,
      [input.customerId, input.tenantId],
    );
    const text = questionText(
      {
        number: row.number,
        contact: contactLabel({ fullName: customer?.full_name ?? null, username: customer?.username ?? null }),
        question,
        contactWords,
      },
      this.conversationLink(input.conversationId),
    );
    if (input.mode === 'live') void this.deliver(row.id, input.tenantId, text);
    return { id: row.id, number: row.number, question, text };
  }

  /** Whether `tell_team` may pass a message on now: both daily limits leave room (stage 3e). */
  async tellCheck(scope: TeamScope): Promise<TellCheck> {
    const [row]: Array<{ conversation_today: number; store_today: number }> = await this.dataSource.query(TELL_CHECK, [
      scope.tenantId,
      scope.conversationId,
    ]);
    if ((row?.conversation_today ?? 0) >= MAX_NOTICES_PER_CONVERSATION_PER_DAY) return { ok: false, reason: 'conversation_limit' };
    if ((row?.store_today ?? 0) >= MAX_NOTICES_PER_STORE_PER_DAY) return { ok: false, reason: 'store_limit' };
    return { ok: true };
  }

  /**
   * Records what a current client sent for the team to act on (the agent's `tell_team`, stage 3e), and in live mode
   * sends it to the store's Telegram chats (not awaited: the message ids are stored when the sends return). Null when
   * it couldn't be recorded: a daily limit was reached since the tool checked.
   */
  async tell(input: TellInput): Promise<ToldNotice | null> {
    const note = input.note.trim().slice(0, 500);
    const contactWords = input.contactWords.trim().slice(0, 1000) || null;
    const row = await this.dataSource.transaction(async (m) => {
      // The store's daily limit, one message at a time.
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`team_notices:${input.tenantId}`]);
      const [inserted] = returnedRows<{ id: string }>(
        await m.query(INSERT_NOTICE, [
          input.tenantId,
          input.conversationId,
          input.customerId,
          input.mode,
          note,
          contactWords,
          MAX_NOTICES_PER_CONVERSATION_PER_DAY,
          MAX_NOTICES_PER_STORE_PER_DAY,
        ]),
      );
      return inserted ?? null;
    });
    if (!row) return null;
    const [customer]: Array<{ full_name: string | null; username: string | null }> = await this.dataSource.query(
      `SELECT full_name, username FROM customers WHERE id = $1 AND tenant_id = $2`,
      [input.customerId, input.tenantId],
    );
    const text = noticeText(
      {
        contact: contactLabel({ fullName: customer?.full_name ?? null, username: customer?.username ?? null }),
        note,
        contactWords,
      },
      this.conversationLink(input.conversationId),
    );
    if (input.mode === 'live') void this.deliverNotice(row.id, input.tenantId, text);
    return { id: row.id, note, text };
  }

  /** The conversation's answers the agent hasn't passed on yet: its next turn runs even with nothing new from the contact. */
  async unrelayed(tenantId: string, conversationId: string): Promise<Array<{ id: string; number: number }>> {
    return this.dataSource.query(
      `SELECT id, number FROM team_questions
        WHERE tenant_id = $1 AND conversation_id = $2 AND status = 'answered' AND relayed_at IS NULL
        ORDER BY asked_at`,
      [tenantId, conversationId],
    );
  }

  /** The agent's reply with these answers was committed. */
  async markRelayed(tenantId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.dataSource.query(
      `UPDATE team_questions SET relayed_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND relayed_at IS NULL`,
      [tenantId, ids],
    );
  }

  /**
   * A manager wrote in this conversation from the Instagram app: its open question, and an answer not yet passed on,
   * are the manager's now (`taken`). Returns how many closed.
   */
  async managerWrote(tenantId: string, conversationId: string): Promise<number> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE team_questions SET status = 'taken', closed_at = now(), updated_at = now()
          WHERE tenant_id = $1 AND conversation_id = $2 AND (status = 'open' OR (status = 'answered' AND relayed_at IS NULL))
          RETURNING id`,
        [tenantId, conversationId],
      ),
    );
    return rows.length;
  }

  // ─── The team ──────────────────────────────────────────────────

  /**
   * «/answer …» from a Telegram chat. Only a chat connected to a store whose profile asks its team counts: anything
   * else gets no answer at all. A reply to a question's message pins the store and the question; a chat connected to
   * several stores must reply.
   */
  async answerCommand(command: TelegramCommand): Promise<string | null> {
    const stores = await this.storesOfChat(command.chatId);
    if (stores.length === 0) return null;
    let tenantId: string | null = null;
    let questionId: string | null = null;
    if (command.replyToMessageId != null) {
      const replied = await this.questionByMessage(stores, { chatId: command.chatId, messageId: command.replyToMessageId });
      if (replied) {
        tenantId = replied.tenant_id;
        questionId = replied.id;
      }
    }
    if (!tenantId) {
      if (stores.length > 1) return SEVERAL_STORES_TEXT;
      tenantId = stores[0];
    }
    return (await this.answerFromTeam({ tenantId, text: command.text, mode: 'live', questionId })).reply;
  }

  /**
   * A plain reply (no /answer) to one of a question's messages, the question or a reminder: not an answer, since only
   * /answer is read (the owner's choice: a teammate's aside in reply mustn't reach the client). The bot says how to
   * answer and nothing else happens. Null for a reply to anything else, which another handler may own (a draft card).
   */
  async plainReply(reply: TelegramReply): Promise<{ answer: string } | null> {
    const stores = await this.storesOfChat(reply.chatId);
    if (stores.length === 0) return null;
    const question = await this.questionByMessage(stores, { chatId: reply.chatId, messageId: reply.replyToMessageId });
    return question ? { answer: PLAIN_REPLY_HINT } : null;
  }

  /**
   * What the team's message does (the Telegram command and the simulator take this one path): the reader decides,
   * code checks it, then the question, the facts and the agent's reply are updated. Never throws: a failure is the
   * bot saying so, with nothing sent or kept.
   */
  async answerFromTeam(input: TeamMessageInput): Promise<TeamAnswerOutcome> {
    const none = { question: null, relayConversationId: null, kept: [] };
    const text = input.text.trim();
    if (!text) return { ...none, action: 'asked_back', reply: USAGE_TEXT };
    try {
      return await this.applyTeamMessage(input, text);
    } catch (err) {
      this.logger.error(`The team's answer for tenant ${input.tenantId} failed: ${(err as Error).message}`);
      return { ...none, action: 'failed', reply: PROCESSING_FAILED_TEXT };
    }
  }

  private async applyTeamMessage(input: TeamMessageInput, text: string): Promise<TeamAnswerOutcome> {
    const none = { question: null, relayConversationId: null, kept: [] };
    const [allOpen, facts, agencyName] = await Promise.all([
      this.openQuestions(input.tenantId, input.mode),
      this.factsForReader(input.tenantId),
      this.agencyName(input.tenantId),
    ]);
    // A caller that knows the conversation (the simulator) looks only at its question, never another chat's.
    const open = input.conversationId ? allOpen.filter((q) => q.conversation_id === input.conversationId) : allOpen;

    // The pin: a reply to the question in Telegram, the caller's conversation, or a leading «№12».
    let pinned: QuestionRow | null = null;
    if (input.questionId) pinned = await this.questionById(input.tenantId, input.questionId);
    else if (input.conversationId) pinned = open[0] ?? null;
    if (!pinned && !input.conversationId) {
      const number = leadingNumber(text);
      if (number != null) pinned = await this.questionByNumber(input.tenantId, number, input.mode);
    }

    const read = await this.reader.read({
      agencyName,
      open: open.map(readerQuestion),
      pinned: pinned ? { ...readerQuestion(pinned), status: pinned.status } : null,
      facts: facts.slice(0, FACTS_FOR_READER).map((f) => ({
        number: f.number,
        scope: f.scope,
        text: f.text,
        contact: f.customer_id ? contactLabel({ fullName: f.full_name, username: f.username }) : null,
        fromQuestion: f.question_number,
      })),
      text,
    });
    const reading = read.reading;
    if (!reading) return { ...none, action: 'failed', reply: READ_FAILED_TEXT };
    const openCopy = open.map(copyOf);

    if (reading.kind === 'list') {
      const store = facts.filter((f) => f.scope === 'store').sort((a, b) => a.number - b.number);
      return { ...none, action: 'listed', reply: listText(store, facts.length - store.length) };
    }
    if (reading.kind === 'unclear') return { ...none, action: 'asked_back', reply: unclearText(openCopy) };

    // Which question: the pinned one; else, from a Telegram chat, the only open one; else ask back.
    let question: QuestionRow | null = null;
    if (reading.kind === 'answer' || reading.kind === 'taken') {
      question = pinned ?? (!input.conversationId && open.length === 1 ? open[0] : null);
      if (!question && open.length > 1) return { ...none, action: 'asked_back', reply: whichQuestionText(openCopy) };
      if (!question && reading.kind === 'taken') return { ...none, action: 'asked_back', reply: `${NOTHING_OPEN_TEXT} ${NOTHING_DONE}` };
      if (question && reading.kind === 'answer' && !reading.reply?.trim()) {
        return { ...none, action: 'asked_back', reply: unclearText(openCopy) };
      }
    }

    const head: string[] = [];
    let action: TeamAnswerAction = reading.kind === 'facts' ? 'facts' : reading.kind === 'taken' ? 'taken' : 'answered';
    let relayConversationId: string | null = null;
    const link = question ? this.conversationLink(question.conversation_id) : null;

    if (question && reading.kind === 'taken') {
      head.push((await this.take(question)) ? answerLines.taken(copyOf(question), link) : answerLines.closed(copyOf(question)));
    } else if (question && reading.kind === 'answer') {
      const answer = reading.reply!.trim().slice(0, ANSWER_CHARS);
      const recorded = await this.recordAnswer(question, answer, input.mode);
      const copy = copyOf(question);
      if (recorded.relay) relayConversationId = question.conversation_id;
      if (recorded.kind === 'late') action = 'late';
      head.push(
        recorded.kind === 'passing'
          ? answerLines.passing(copy, answer)
          : recorded.kind === 'updated'
            ? answerLines.updated(copy, answer)
            : recorded.kind === 'waiting'
              ? answerLines.waiting(copy, answer)
              : recorded.kind === 'relayed'
                ? answerLines.relayed(copy, link)
                : recorded.kind === 'closed'
                  ? answerLines.closed(copy)
                  : answerLines.late(copy, link),
      );
    } else if (reading.kind === 'answer') {
      // Nothing is open: what it says is kept like any fact.
      head.push(NOTHING_OPEN_TEXT);
      action = 'facts';
    } else if (reading.understood.trim()) {
      head.push(`Зрозумів так: ${reading.understood.trim()}`);
    }

    const { lines, kept } = await this.applyFacts(input, text, reading, { question, pinned, facts });
    // Each kept line carries its own command (forget, widen), so a confirmation ends with nothing more.
    const tail = kept.length === 0 && lines.length === 0 && reading.kind !== 'taken' ? ["💾 Нічого не запам'ятав."] : [];
    const factLines = [...lines, ...tail];
    return {
      reply: [...head, ...(head.length > 0 && factLines.length > 0 ? [''] : []), ...factLines].join('\n'),
      action,
      question: question ? { id: question.id, number: question.number, conversationId: question.conversation_id } : null,
      relayConversationId,
      kept,
    };
  }

  /**
   * The facts a message keeps, forgets or moves. A lead's facts go to the question's contact, or to the contact the
   * message names by @username; the scope is the reader's, narrowed by `scopeFor`, never widened.
   */
  private async applyFacts(
    input: TeamMessageInput,
    teamText: string,
    reading: TeamReading,
    ctx: { question: QuestionRow | null; pinned: QuestionRow | null; facts: FactRow[] },
  ): Promise<{ lines: string[]; kept: TeamAnswerOutcome['kept'] }> {
    const lines: string[] = [];
    const kept: TeamAnswerOutcome['kept'] = [];
    const source = ctx.question ?? ctx.pinned;
    let lead: Lead | null = source
      ? { id: source.customer_id, label: contactLabel({ fullName: source.full_name, username: source.username }) }
      : null;
    // «запам'ятай для @olena.cafe: …»: a fact with no question is that lead's when the message names them.
    const named = reading.kind === 'facts' && !source && reading.contact ? usernameKey(reading.contact) : null;
    if (named) lead = await this.customerByUsername(input.tenantId, named);
    const identity = lead ? await this.contactIdentity(input.tenantId, lead.id) : null;
    const keeps = reading.keep.filter((k) => k.text.trim()).slice(0, MAX_KEPT_PER_MESSAGE);

    for (const keep of keeps) {
      const decided: ReturnType<typeof scopeFor> = named && lead
        ? { scope: 'contact' }
        : scopeFor(keep, { about: source?.about ?? null, teamText, contact: identity, lines: keeps.length });
      if (decided.scope === 'contact' && !lead) {
        lines.push(
          named
            ? `Не знайшов контакт @${named} серед контактів магазину, тож «${cut(keep.text, 120)}» не запам'ятав.`
            : `Для кого «${cut(keep.text, 120)}»? Напишіть @username клієнта: /answer запам'ятай для @username: …`,
        );
        continue;
      }
      const customerId = decided.scope === 'contact' ? lead!.id : null;
      const old = keep.replaces != null ? ctx.facts.find((f) => f.number === keep.replaces) : undefined;
      // Only a fact of the same scope, and for a lead's fact the same lead, is replaced; otherwise both stay.
      const replaces = old && old.scope === decided.scope && old.customer_id === customerId ? old : null;
      const fact = await this.keepFact({
        tenantId: input.tenantId,
        scope: decided.scope,
        customerId,
        text: keep.text.trim().slice(0, FACT_CHARS),
        questionId: source?.id ?? null,
        conversationId: source?.conversation_id ?? input.conversationId ?? null,
        replaces: replaces?.id || null,
      });
      if (decided.scope === 'store') {
        // A store-wide answer is a line in the agency's notes; a corrected one takes its old line's place.
        await this.editNotes(input.tenantId, (doc) =>
          replaces ? replaceFact(doc, replaces.number, fact.number, fact.text) : appendFact(doc, fact.number, fact.text),
        );
      }
      kept.push({ id: fact.id, number: fact.number, scope: decided.scope, text: fact.text });
      lines.push(
        keptLine({
          number: fact.number,
          scope: decided.scope,
          text: fact.text,
          replaced: replaces?.number ?? null,
          contact: lead?.label ?? null,
          // A lead's fact from a question about the agency may be the usual price after all: say how to widen it,
          // unless the line names the lead (widening it would be refused).
          widenHint:
            decided.scope === 'contact' && source?.about === 'agency' && !(identity && namesContact(fact.text, identity)),
        }),
      );
    }

    for (const number of [...new Set(reading.forget)]) {
      const fact = ctx.facts.find((f) => f.number === number);
      if (!fact) {
        lines.push(`Факту №${number} не знайшов.`);
        continue;
      }
      if (fact.scope === 'store') await this.editNotes(input.tenantId, (doc) => removeFact(doc, number).doc);
      if (fact.id) {
        await this.dataSource.query(
          `UPDATE team_facts SET removed_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2 AND removed_at IS NULL`,
          [fact.id, input.tenantId],
        );
      }
      lines.push(forgotLine({ number, scope: fact.scope, text: cut(fact.text, 200) }));
    }

    for (const move of reading.rescope) {
      const fact = ctx.facts.find((f) => f.number === move.fact);
      if (!fact) {
        lines.push(`Факту №${move.fact} не знайшов.`);
        continue;
      }
      if (fact.scope === move.scope) {
        lines.push(`Факт №${fact.number} уже ${move.scope === 'store' ? 'для всіх клієнтів' : 'для одного клієнта'}.`);
        continue;
      }
      const text = (move.text?.trim() || fact.text).slice(0, FACT_CHARS);
      if (move.scope === 'store') {
        const whose = fact.customer_id ? await this.contactIdentity(input.tenantId, fact.customer_id) : null;
        if (whose && namesContact(text, whose)) {
          lines.push(
            `Факт №${fact.number} згадує клієнта, тому для всіх його не зробив. Напишіть, як запам'ятати для всіх: ` +
              "/answer запам'ятай для всіх: …",
          );
          continue;
        }
        await this.moveFact(input.tenantId, fact.id, 'store', null, text);
        await this.editNotes(input.tenantId, (doc) => appendFact(doc, fact.number, text));
        kept.push({ id: fact.id, number: fact.number, scope: 'store', text, moved: true });
        lines.push(`🔁 №${fact.number} тепер у нотатках агенції, для всіх клієнтів: «${text}»`);
      } else {
        const target: Lead | null = lead ?? (fact.question_customer_id ? await this.leadById(input.tenantId, fact.question_customer_id) : null);
        if (!target) {
          lines.push(`Для кого факт №${fact.number}? Напишіть @username клієнта: /answer зроби №${fact.number} тільки для @username`);
          continue;
        }
        if (!fact.id) {
          // A numbered line the owner wrote in the notes themselves: nothing to move.
          lines.push(`№${fact.number} є лише в нотатках агенції: змініть його там, у налаштуваннях.`);
          continue;
        }
        await this.editNotes(input.tenantId, (doc) => removeFact(doc, fact.number).doc);
        await this.moveFact(input.tenantId, fact.id, 'contact', target.id, text);
        kept.push({ id: fact.id, number: fact.number, scope: 'contact', text, moved: true });
        lines.push(`🔁 Факт №${fact.number} тепер тільки для цього клієнта (${target.label}): «${text}»`);
      }
    }
    return { lines, kept };
  }

  /**
   * An answer to a question, by its state. Open (or answered, not yet passed on): stored, and in live mode the
   * agent's reply re-armed while Instagram's window is open; after the window it is kept, not sent (`late`).
   */
  private async recordAnswer(
    question: QuestionRow,
    answer: string,
    mode: 'live' | 'demo',
  ): Promise<{ kind: 'passing' | 'updated' | 'waiting' | 'relayed' | 'closed' | 'late'; relay: boolean }> {
    if (question.status === 'expired') return { kind: 'late', relay: false };
    if (question.status === 'taken') return { kind: 'closed', relay: false };
    if (question.status === 'answered' && question.relayed_at) return { kind: 'relayed', relay: false };
    if (question.mode === 'live' && !(await this.windowOpen(question.conversation_id))) {
      if (question.status === 'open') await this.expire(question);
      return { kind: 'late', relay: false };
    }
    const updated = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE team_questions SET status = 'answered', answer = $2, answered_at = now(), updated_at = now()
          WHERE id = $1 AND (status = 'open' OR (status = 'answered' AND relayed_at IS NULL))
          RETURNING id`,
        [question.id, answer],
      ),
    );
    if (updated.length === 0) return { kind: 'closed', relay: false };
    const kind = question.status === 'answered' ? 'updated' : 'passing';
    if (mode === 'demo') return { kind, relay: true };
    return (await this.rearm(question)) ? { kind, relay: true } : { kind: 'waiting', relay: false };
  }

  /** «Я сам відповім»: the question is the team's, and the chat goes to a manager. False when it was already closed. */
  private async take(question: QuestionRow): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE team_questions SET status = 'taken', closed_at = now(), updated_at = now()
          WHERE id = $1 AND (status = 'open' OR (status = 'answered' AND relayed_at IS NULL))
          RETURNING id`,
        [question.id],
      ),
    );
    if (rows.length === 0) return false;
    await this.toManager(question, 'team_question_taken');
    return true;
  }

  /** Instagram's window closed: the question expires and, for a live one, the chat goes to a manager. */
  private async expire(question: Pick<QuestionRow, 'id' | 'tenant_id' | 'conversation_id' | 'mode'>): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE team_questions SET status = 'expired', closed_at = now(), updated_at = now()
          WHERE id = $1 AND status = 'open' RETURNING id`,
        [question.id],
      ),
    );
    if (rows.length > 0 && question.mode === 'live') await this.toManager(question, 'team_question_expired');
    return rows.length > 0;
  }

  // ─── No answer ─────────────────────────────────────────────────

  /** Every 10 minutes: resend what never reached the chats, the reminder after an hour, the one at 20 h, the expiry. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick(): Promise<void> {
    if (!this.config.get<boolean>('teamQuestions.workerEnabled')) return;
    if (this.checking) return;
    this.checking = true;
    try {
      await this.checkOpen();
    } catch (err) {
      this.logger.error(`Checking open team questions failed: ${(err as Error).message}`);
    } finally {
      this.checking = false;
    }
  }

  async checkOpen(): Promise<{ resent: number; remindedEarly: number; reminded: number; expired: number }> {
    const resent = (await this.resendUndelivered()) + (await this.resendNotices());
    const remindedEarly = await this.remindEarly();
    const reminded = await this.remind();
    const expired = await this.expireDue();
    return { resent, remindedEarly, reminded, expired };
  }

  /** A live question no chat got (Telegram down, or no bot token at the time): tried again. */
  private async resendUndelivered(): Promise<number> {
    if (!this.telegram.configured()) return 0;
    const rows: Array<QuestionRow & { asked_at: Date }> = await this.dataSource.query(
      `SELECT ${QUESTION_COLUMNS}, q.asked_at FROM ${QUESTIONS_FROM}
        WHERE q.status = 'open' AND q.mode = 'live' AND q.telegram_messages = '[]'::jsonb
          AND q.asked_at < now() - interval '2 minutes' AND q.asked_at > now() - make_interval(hours => $1)
        ORDER BY q.asked_at
        LIMIT 50`,
      [REMIND_AFTER_HOURS],
    );
    let resent = 0;
    for (const q of rows) {
      if ((await this.deliver(q.id, q.tenant_id, questionText(copyOf(q), this.conversationLink(q.conversation_id)))) > 0) resent++;
      else await this.alerts.undelivered({ tenantId: q.tenant_id, what: 'Питання AI-агента до команди', since: q.asked_at });
    }
    return resent;
  }

  /**
   * «📌 Клієнт пише» that no chat got, tried again for two days: the agent told the client the team has it. Not once a
   * manager has written there since: they saw it in Direct.
   */
  private async resendNotices(): Promise<number> {
    if (!this.telegram.configured()) return 0;
    const rows: Array<{
      id: string;
      tenant_id: string;
      conversation_id: string;
      text: string;
      contact_words: string | null;
      created_at: Date;
      full_name: string | null;
      username: string | null;
    }> = await this.dataSource.query(
      `SELECT n.id, n.tenant_id, n.conversation_id, n.text, n.contact_words, n.created_at, cu.full_name, cu.username
         FROM team_notices n JOIN customers cu ON cu.id = n.customer_id
        WHERE n.mode = 'live' AND n.telegram_messages = '[]'::jsonb AND n.text IS NOT NULL
          AND n.created_at < now() - interval '2 minutes' AND n.created_at > now() - interval '48 hours'
          AND NOT EXISTS (SELECT 1 FROM messages m
                           WHERE m.conversation_id = n.conversation_id AND m.role = $1 AND m.created_at > n.created_at)
        ORDER BY n.created_at
        LIMIT 50`,
      [MessageRole.Manager],
    );
    let resent = 0;
    for (const n of rows) {
      const contact = contactLabel({ fullName: n.full_name, username: n.username });
      const text = noticeText({ contact, note: n.text, contactWords: n.contact_words }, this.conversationLink(n.conversation_id), { late: true });
      if ((await this.deliverNotice(n.id, n.tenant_id, text)) > 0) resent++;
      else await this.alerts.undelivered({ tenantId: n.tenant_id, what: 'Повідомлення клієнта для команди', since: n.created_at });
    }
    return resent;
  }

  /**
   * «⏰ №12 · …: клієнт чекає вже годину»: once, an hour after a live question still open (stage 3f: the check is
   * silent, so the contact has had nothing). Claimed in one UPDATE; skipped once the 20-hour reminder went. As a reply
   * to the question, so a reply to it pins the question too; a question no chat got is repeated in full.
   */
  private async remindEarly(): Promise<number> {
    const due = returnedRows<QuestionRow>(
      await this.dataSource.query(
        `UPDATE team_questions q SET early_reminded_at = now(), updated_at = now()
           FROM customers cu
          WHERE cu.id = q.customer_id AND q.status = 'open' AND q.mode = 'live'
            AND q.early_reminded_at IS NULL AND q.reminded_at IS NULL
            AND q.asked_at <= now() - make_interval(mins => $1)
            AND q.asked_at > now() - make_interval(hours => $2)
          RETURNING ${QUESTION_COLUMNS}`,
        [EARLY_REMIND_AFTER_MINUTES, REMIND_AFTER_HOURS],
      ),
    );
    for (const q of due) {
      const messages = q.telegram_messages ?? [];
      const text = earlyReminderText({ ...copyOf(q), delivered: messages.length > 0 }, this.conversationLink(q.conversation_id));
      const sent = messages.length > 0 ? await this.telegram.replyIn(messages, text) : await this.telegram.postToTenant(q.tenant_id, text);
      if (sent.length > 0) await this.addMessages(q.id, sent);
    }
    return due.length;
  }

  /** «⏰ №12 без відповіді»: once, 20 hours after the contact's last message (claimed in one UPDATE). */
  private async remind(): Promise<number> {
    const due = returnedRows<QuestionRow & { last_said: Date | null }>(
      await this.dataSource.query(
        `UPDATE team_questions q SET reminded_at = now(), updated_at = now()
           FROM customers cu
          WHERE cu.id = q.customer_id AND q.status = 'open' AND q.mode = 'live' AND q.reminded_at IS NULL
            AND COALESCE(${LAST_SAID}, q.asked_at) < now() - make_interval(hours => $1)
            AND COALESCE(${LAST_SAID}, q.asked_at) > now() - make_interval(hours => $2)
          RETURNING ${QUESTION_COLUMNS}, COALESCE(${LAST_SAID}, q.asked_at) AS last_said`,
        [REMIND_AFTER_HOURS, WINDOW_HOURS],
      ),
    );
    for (const q of due) {
      const since = q.last_said ? (Date.now() - new Date(q.last_said).getTime()) / 3_600_000 : REMIND_AFTER_HOURS;
      const messages = q.telegram_messages ?? [];
      const text = reminderText(
        { ...copyOf(q), hoursLeft: WINDOW_HOURS - since, delivered: messages.length > 0 },
        this.conversationLink(q.conversation_id),
      );
      const sent = messages.length > 0 ? await this.telegram.replyIn(messages, text) : await this.telegram.postToTenant(q.tenant_id, text);
      // A reply to the reminder pins the question too.
      if (sent.length > 0) await this.addMessages(q.id, sent);
    }
    return due.length;
  }

  /** Instagram's 24 hours passed: the question expires; a live one's chat goes to a manager and the team is told. */
  private async expireDue(): Promise<number> {
    const due = returnedRows<QuestionRow>(
      await this.dataSource.query(
        `UPDATE team_questions q SET status = 'expired', closed_at = now(), updated_at = now()
           FROM customers cu
          WHERE cu.id = q.customer_id AND q.status = 'open'
            AND COALESCE(${LAST_SAID}, q.asked_at) <= now() - make_interval(hours => $1)
          RETURNING ${QUESTION_COLUMNS}`,
        [WINDOW_HOURS],
      ),
    );
    for (const q of due) {
      if (q.mode !== 'live') continue;
      await this.toManager(q, 'team_question_expired');
      const text = expiredText(copyOf(q), this.conversationLink(q.conversation_id));
      const messages = q.telegram_messages ?? [];
      if (messages.length > 0) await this.telegram.replyIn(messages, text);
      else await this.telegram.postToTenant(q.tenant_id, text);
    }
    return due.length;
  }

  // ─── The admin (endpoints for the Settings redesign) ───────────

  /** The leads' kept facts, newest first. The store-wide answers are lines in the agency's notes, edited there. */
  async facts(tenantId: string): Promise<TeamFactListItem[]> {
    const rows: Array<{
      id: string;
      number: number;
      scope: TeamFactScope;
      text: string;
      kept_at: Date;
      customer_id: string | null;
      username: string | null;
      full_name: string | null;
      question_number: number | null;
    }> = await this.dataSource.query(
      `SELECT f.id, f.number, f.scope, f.text, f.kept_at, f.customer_id, cu.username, cu.full_name, q.number AS question_number
         FROM team_facts f
         LEFT JOIN customers cu ON cu.id = f.customer_id
         LEFT JOIN team_questions q ON q.id = f.question_id
        WHERE f.tenant_id = $1 AND f.scope = 'contact' AND f.removed_at IS NULL AND f.text IS NOT NULL
        ORDER BY f.number DESC
        LIMIT 500`,
      [tenantId],
    );
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      scope: r.scope,
      text: r.text,
      keptAt: r.kept_at,
      contact: r.customer_id ? { id: r.customer_id, username: r.username, fullName: r.full_name } : null,
      question: r.question_number,
    }));
  }

  /** The admin removes a lead's fact: the agent stops seeing it. False for an unknown one, a store-wide one, or another store's. */
  async removeFact(tenantId: string, id: string): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE team_facts SET removed_at = now(), updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND scope = 'contact' AND removed_at IS NULL
          RETURNING id`,
        [id, tenantId],
      ),
    );
    return rows.length > 0;
  }

  /**
   * Facts kept by a test (the owner's test chat, the simulator) taken away again: the rows deleted and a store-wide
   * one's line taken out of the agency's notes, so a test answer never stays in what the agent knows.
   */
  async dropFacts(tenantId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const dropped = returnedRows<{ number: number; scope: TeamFactScope }>(
      await this.dataSource.query(`DELETE FROM team_facts WHERE tenant_id = $1 AND id = ANY($2::uuid[]) RETURNING number, scope`, [
        tenantId,
        ids,
      ]),
    );
    const numbers = dropped.filter((f) => f.scope === 'store').map((f) => f.number);
    if (numbers.length > 0) await this.editNotes(tenantId, (doc) => numbers.reduce((d, n) => removeFact(d, n).doc, doc));
  }

  // ─── internals ─────────────────────────────────────────────────

  /** Sends a question to the store's chats and stores where it went. Never throws. */
  private async deliver(id: string, tenantId: string, text: string): Promise<number> {
    try {
      const sent = await this.telegram.postToTenant(tenantId, text);
      if (sent.length > 0) await this.addMessages(id, sent);
      return sent.length;
    } catch (err) {
      this.logger.warn(`Sending team question ${id} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  private async addMessages(id: string, sent: SentTelegramMessage[]): Promise<void> {
    await this.dataSource.query(
      `UPDATE team_questions SET telegram_messages = telegram_messages || $2::jsonb, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(sent)],
    );
  }

  /** Sends a message about a current client to the store's chats and stores where it went. Never throws. */
  private async deliverNotice(id: string, tenantId: string, text: string): Promise<number> {
    try {
      const sent = await this.telegram.postToTenant(tenantId, text);
      if (sent.length > 0) {
        await this.dataSource.query(`UPDATE team_notices SET telegram_messages = telegram_messages || $2::jsonb WHERE id = $1`, [
          id,
          JSON.stringify(sent),
        ]);
      }
      return sent.length;
    } catch (err) {
      this.logger.warn(`Sending team notice ${id} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  /** Stores whose Telegram chats include this one and whose agent asks its team. */
  private async storesOfChat(chatId: string): Promise<string[]> {
    const stores = await this.telegram.tenantsOfChat(chatId);
    return stores.filter((s) => profileRunner(s.agentProfile)?.teamQuestions).map((s) => s.tenantId);
  }

  private async questionByMessage(tenantIds: string[], message: SentTelegramMessage): Promise<{ id: string; tenant_id: string } | null> {
    const [row]: Array<{ id: string; tenant_id: string }> = await this.dataSource.query(
      `SELECT id, tenant_id FROM team_questions
        WHERE tenant_id = ANY($1::uuid[]) AND telegram_messages @> $2::jsonb
        ORDER BY asked_at DESC
        LIMIT 1`,
      [tenantIds, JSON.stringify([message])],
    );
    return row ?? null;
  }

  private async openQuestions(tenantId: string, mode: 'live' | 'demo'): Promise<QuestionRow[]> {
    return this.dataSource.query(
      `SELECT ${QUESTION_COLUMNS} FROM ${QUESTIONS_FROM}
        WHERE q.tenant_id = $1 AND q.status = 'open' AND q.mode = $2
        ORDER BY q.asked_at
        LIMIT 20`,
      [tenantId, mode],
    );
  }

  private async questionById(tenantId: string, id: string): Promise<QuestionRow | null> {
    const [row]: QuestionRow[] = await this.dataSource.query(
      `SELECT ${QUESTION_COLUMNS} FROM ${QUESTIONS_FROM} WHERE q.id = $1 AND q.tenant_id = $2`,
      [id, tenantId],
    );
    return row ?? null;
  }

  private async questionByNumber(tenantId: string, number: number, mode: 'live' | 'demo'): Promise<QuestionRow | null> {
    const [row]: QuestionRow[] = await this.dataSource.query(
      `SELECT ${QUESTION_COLUMNS} FROM ${QUESTIONS_FROM} WHERE q.tenant_id = $1 AND q.number = $2 AND q.mode = $3`,
      [tenantId, number, mode],
    );
    return row ?? null;
  }

  /**
   * The facts the reader may forget, move or replace by number: the store-wide answers as the agency's notes hold them
   * now (the owner may have edited a line; one whose number they removed is just notes), then the leads' facts, newest
   * first. A numbered line the owner wrote themselves has no row (`id` empty).
   */
  private async factsForReader(tenantId: string): Promise<FactRow[]> {
    const lines = parseFactLines(await this.notesOf(tenantId));
    const [rows, leads]: [Array<{ id: string; number: number; question_number: number | null; question_customer_id: string | null }>, FactRow[]] =
      await Promise.all([
        lines.length > 0
          ? this.dataSource.query(
              `SELECT f.id, f.number, q.number AS question_number, q.customer_id AS question_customer_id
                 FROM team_facts f LEFT JOIN team_questions q ON q.id = f.question_id
                WHERE f.tenant_id = $1 AND f.number = ANY($2::int[])`,
              [tenantId, lines.map((l) => l.number)],
            )
          : Promise.resolve([]),
        this.dataSource.query(
          `SELECT f.id, f.number, f.scope, f.customer_id, f.text, q.number AS question_number,
                  q.customer_id AS question_customer_id, cu.username, cu.full_name
             FROM team_facts f
             LEFT JOIN team_questions q ON q.id = f.question_id
             LEFT JOIN customers cu ON cu.id = f.customer_id
            WHERE f.tenant_id = $1 AND f.scope = 'contact' AND f.removed_at IS NULL AND f.text IS NOT NULL
            ORDER BY f.kept_at DESC
            LIMIT $2`,
          [tenantId, FACTS_FOR_READER],
        ),
      ]);
    const byNumber = new Map(rows.map((r) => [r.number, r]));
    const store: FactRow[] = lines.map((l) => {
      const row = byNumber.get(l.number);
      return {
        id: row?.id ?? '',
        number: l.number,
        scope: 'store',
        customer_id: null,
        text: l.text,
        question_number: row?.question_number ?? null,
        question_customer_id: row?.question_customer_id ?? null,
        username: null,
        full_name: null,
      };
    });
    return [...store, ...leads].slice(0, FACTS_FOR_READER);
  }

  private async notesOf(tenantId: string): Promise<string> {
    const [row]: Array<{ knowledge_doc: string | null }> = await this.dataSource.query(
      `SELECT knowledge_doc FROM store_configs WHERE tenant_id = $1`,
      [tenantId],
    );
    return row?.knowledge_doc ?? '';
  }

  /** The agency's notes changed under a lock on the store's row: the owner's Save merges around it (`mergeNotes`). */
  private async editNotes(tenantId: string, edit: (doc: string) => string): Promise<void> {
    await this.dataSource.transaction(async (m) => {
      const [row]: Array<{ knowledge_doc: string | null }> = await m.query(
        `SELECT knowledge_doc FROM store_configs WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId],
      );
      if (!row) return;
      const before = row.knowledge_doc ?? '';
      const after = edit(before);
      if (after === before) return;
      await m.query(`UPDATE store_configs SET knowledge_doc = $2, updated_at = now() WHERE tenant_id = $1`, [tenantId, after.trim() ? after : null]);
    });
  }

  /** What identifies a lead in a line: their record's username, name and phone, and what their briefs hold. */
  private async contactIdentity(tenantId: string, customerId: string): Promise<ContactIdentity> {
    const [customers, briefs]: [
      Array<{ username: string | null; full_name: string | null; phone: string | null }>,
      Array<{ contact_telegram: string | null; contact_name: string | null; contact_phone: string | null }>,
    ] = await Promise.all([
      this.dataSource.query(`SELECT username, full_name, phone FROM customers WHERE id = $1 AND tenant_id = $2`, [customerId, tenantId]),
      this.dataSource.query(
        `SELECT contact_telegram, contact_name, contact_phone FROM lead_briefs WHERE customer_id = $1 AND tenant_id = $2`,
        [customerId, tenantId],
      ),
    ]);
    const present = (values: Array<string | null | undefined>) => [...new Set(values.filter((v): v is string => !!v?.trim()))];
    return {
      names: present([...customers.flatMap((c) => [c.username, c.full_name]), ...briefs.flatMap((b) => [b.contact_telegram, b.contact_name])]),
      phones: present([...customers.map((c) => c.phone), ...briefs.map((b) => b.contact_phone)]),
    };
  }

  private async customerByUsername(tenantId: string, username: string): Promise<Lead | null> {
    const [row]: Array<{ id: string; username: string | null; full_name: string | null }> = await this.dataSource.query(
      `SELECT id, username, full_name FROM customers
        WHERE tenant_id = $1 AND lower(username) = $2
        ORDER BY last_seen_at DESC NULLS LAST
        LIMIT 1`,
      [tenantId, username],
    );
    return row ? { id: row.id, label: contactLabel({ fullName: row.full_name, username: row.username }) } : null;
  }

  private async leadById(tenantId: string, customerId: string): Promise<Lead | null> {
    const [row]: Array<{ id: string; username: string | null; full_name: string | null }> = await this.dataSource.query(
      `SELECT id, username, full_name FROM customers WHERE id = $1 AND tenant_id = $2`,
      [customerId, tenantId],
    );
    return row ? { id: row.id, label: contactLabel({ fullName: row.full_name, username: row.username }) } : null;
  }

  /** A new fact, numbered for the store, replacing an outdated one when given. */
  private async keepFact(f: {
    tenantId: string;
    scope: TeamFactScope;
    customerId: string | null;
    text: string;
    questionId: string | null;
    conversationId: string | null;
    replaces: string | null;
  }): Promise<{ id: string; number: number; text: string }> {
    return this.dataSource.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`team_facts:${f.tenantId}`]);
      const [row] = returnedRows<{ id: string; number: number }>(
        await m.query(
          `INSERT INTO team_facts (tenant_id, number, scope, customer_id, text, question_id, conversation_id)
           SELECT $1::uuid, COALESCE((SELECT max(number) FROM team_facts WHERE tenant_id = $1::uuid), 0) + 1, $2::text,
                  $3::uuid, $4::text, $5::uuid, $6::uuid
           RETURNING id, number`,
          [f.tenantId, f.scope, f.customerId, f.text, f.questionId, f.conversationId],
        ),
      );
      if (f.replaces) {
        await m.query(
          `UPDATE team_facts SET removed_at = now(), replaced_by = $3, updated_at = now()
            WHERE id = $1 AND tenant_id = $2 AND removed_at IS NULL`,
          [f.replaces, f.tenantId, row.id],
        );
      }
      return { id: row.id, number: row.number, text: f.text };
    });
  }

  private async moveFact(tenantId: string, id: string, scope: TeamFactScope, customerId: string | null, text: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE team_facts SET scope = $3, customer_id = $4, text = $5, updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND removed_at IS NULL`,
      [id, tenantId, scope, customerId, text],
    );
  }

  /** The contact's last message in the conversation is under 24 hours old: the agent may still write there. */
  private async windowOpen(conversationId: string): Promise<boolean> {
    const [row]: Array<{ open: boolean | null }> = await this.dataSource.query(
      `SELECT max(created_at) > now() - make_interval(hours => $2) AS open
         FROM messages WHERE conversation_id = $1 AND role = $3`,
      [conversationId, WINDOW_HOURS, MessageRole.User],
    );
    return row?.open === true;
  }

  /**
   * The agent passes the answer on now: the conversation's reply is due, as after «Так, відповідати», when it is an
   * active Instagram conversation and the contact's last message is under 24 hours old. The last message is the
   * agent's own («уточню в команди»), so unlike that re-arm it doesn't need to be the contact's.
   */
  private async rearm(question: Pick<QuestionRow, 'tenant_id' | 'conversation_id'>): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE conversations c SET reply_due_at = now()
          WHERE c.id = $1 AND c.tenant_id = $2 AND c.status = $3 AND c.channel = 'instagram'
            AND (SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.role = $4)
                > now() - make_interval(hours => $5)
          RETURNING c.id`,
        [question.conversation_id, question.tenant_id, ConversationStatus.Active, MessageRole.User, WINDOW_HOURS],
      ),
    );
    return rows.length > 0;
  }

  /** The chat goes to a manager, as a handoff leaves it: the agent stays out until someone releases it. */
  private async toManager(question: Pick<QuestionRow, 'tenant_id' | 'conversation_id'>, reason: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE conversations SET status = $3, needs_handoff = true, handoff_reason = $4, updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND status = $5`,
      [question.conversation_id, question.tenant_id, ConversationStatus.HumanInControl, reason, ConversationStatus.Active],
    );
  }

  private async agencyName(tenantId: string): Promise<string> {
    const [row]: Array<{ name: string }> = await this.dataSource.query(`SELECT name FROM tenants WHERE id = $1`, [tenantId]);
    return row?.name ?? '';
  }

  private conversationLink(conversationId: string): string | null {
    const admin = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    return admin ? `${admin}/conversations/${conversationId}` : null;
  }
}
