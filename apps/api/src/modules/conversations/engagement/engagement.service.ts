import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ConversationStatus, MessageRole } from '@direct-mate/shared';
import { returnedRows } from '../../../common/db';
import type { AgentHistoryEntry } from '../../agent/agent.types';
import { trailingCustomerWords } from '../../agent/customer-text';
import { managerPauseHoursOf, parseAgencyConfig, type AgencyConfig } from '../../agent/profiles/agency/agency-config';
import { profileRunner } from '../../agent/profiles/agent-profile';
import type { AgentStoreSettings } from '../../agent/store-settings.service';
import { backgroundTrace, type BackgroundTrace, type ContactBackgroundView } from '../../contact-backgrounds/background-kinds';
import { ContactBackgroundsService } from '../../contact-backgrounds/contact-backgrounds.service';
import { FirstContactReader, type FirstContactOutcome } from '../../contact-backgrounds/first-contact-reader';
import { LeadBriefService } from '../../leads/lead-brief.service';
import { TelegramService, type TapOutcome, type TelegramButton, type TelegramTap } from '../../notifications/telegram.service';
import { clockTime } from '../../reply-drafts/reply-drafts-text';
import {
  ANSWERED_VERDICTS,
  applyRules,
  onNeverAnswerList,
  type EngagementRule,
  type ScreenVerdict,
  type Standing,
  type StandingReason,
} from './engagement-rules';
import { EngagementScreen } from './engagement-screen';

/** Contacts of one store the team is asked about per rolling day. */
export const MAX_ENGAGE_QUESTIONS_PER_DAY = 10;
/** The same contact is asked again only after this many days. */
const ASK_AGAIN_AFTER_DAYS = 7;
/** A failure notice to us at most this often per store. */
const NOTICE_EVERY_MS = 10 * 60 * 1000;
/** The admin's lists stop here. */
export const MAX_LISTED_CONTACTS = 200;
const TAP = /^eg:([myn]):([0-9a-f-]{36})$/i;
/** Contacts of one store the team is asked «Цей чат завжди вестиме менеджер?» about per rolling day (stage 3b). */
export const MAX_OWNERSHIP_QUESTIONS_PER_DAY = 10;
/** The agent's pause after a manager's message in a chat the team said it may answer (`engage`). */
export const RELEASED_PAUSE_MINUTES = 30;
const OWN_TAP = /^own:([yn]):([0-9a-f-]{36})$/i;
const MINUTE_MS = 60_000;

/** A manager's message in a chat, as `managerReplied` needs it. */
export interface ManagerReply {
  tenantId: string;
  conversationId: string;
  customerId: string;
  settings: Pick<AgentStoreSettings, 'agencyConfig' | 'operatingMode'>;
}

/** One turn, as the rules need it. */
export interface EngagementTurn {
  tenantId: string;
  conversationId: string;
  customerId: string;
  mode: 'live' | 'demo' | 'dry_run';
  /** The trace source: the read on first contact runs only for a real Instagram turn (stage 5a). */
  source?: string;
  /** The history the agent would get; it ends with the contact's new messages. */
  history: AgentHistoryEntry[];
  settings: Pick<AgentStoreSettings, 'tenantName' | 'agencyConfig'> & Partial<Pick<AgentStoreSettings, 'profile' | 'timezone'>>;
}

/** Whether the agent answers this turn, and which rule said so. */
export interface EngagementDecision {
  answer: boolean;
  rule: EngagementRule;
  /** A silent decision's reason: the rule's key, the screen's verdict, or `screen_failed`. */
  silentReason?: string;
  verdict?: ScreenVerdict;
  /**
   * The screen's model and time when it ran (rule 7), why it failed, and whether the new messages ask about the
   * agency's services (what makes a contact it silenced worth asking the team about).
   */
  screen?: { model: string; ms: number; error?: string; asksAboutServices?: boolean };
  /** `config_invalid`: what doesn't parse, for the trace (as the agent's own silence carried it before 3a). */
  detail?: string;
  /**
   * A line for the agent's turn context: the team said to answer this contact (`ENGAGED_NOTE`), or the screen took
   * them for a current client (`CLIENT_NOTE`).
   */
  note?: string;
  /** The background the screen and the agent were given (stage 5a), for the trace. */
  background?: BackgroundTrace;
  /** The read on first contact, when this turn did one (stage 5a). */
  firstContact?: { status: Exclude<FirstContactOutcome['status'], 'skipped'>; ms: number; error?: string };
}

/**
 * For a contact the team said to answer (`engage`: «Так, відповідати», or «Ні, AI-агент може відповідати» after a
 * manager wrote). What a manager arranged the agent doesn't confirm itself: since stage 3c it asks the team.
 */
export const ENGAGED_NOTE =
  "The agency's team asked you to answer this contact, also in a chat where a manager has written. What a manager " +
  "arranged (dates, prices, anything extra) you don't confirm or change yourself: ask the team (ask_team, about the " +
  "contact) and tell the contact you're checking.";

/** The screen took the contact for a current client of the agency (stage 3e): the agent helps them, it doesn't sell. */
export const CLIENT_NOTE =
  'This contact looks like a current client of the agency: work for them is already under way. Help them as ' +
  '«Current clients» says; don\'t sell to them or ask the questions of «What to find out» unless they ask about a ' +
  'new service.';

/** A contact with a standing, for the admin's lists («Кому AI-агент не відповідає»). */
export interface EngagementContact {
  id: string;
  /** Null when unknown or cleared by the personal-data scrub. */
  username: string | null;
  fullName: string | null;
  standing: Standing;
  reason: StandingReason | null;
  at: Date | null;
  /** Their latest conversation. */
  conversationId: string | null;
}

/** The engagement buttons' labels (`eg:`), quoted in the line a tap adds. */
const TAP_BUTTONS = { m: 'Не лід — не відповідати', y: 'Так, відповідати', n: 'Ні, не відповідати' } as const;
/** The ownership question's buttons (`own:`). */
const OWNERSHIP_BUTTONS = { y: 'Так, завжди менеджер', n: 'Ні, AI-агент може відповідати' } as const;
/** Where the team undoes a mute: the Settings card of that title (Контакти), its list «Не відповідає». */
const UNDO_MUTE = 'Повернути: Налаштування → Контакти → «Кому AI-агент не відповідає».';

/**
 * Who tapped and when: «(Вікторія, 14:40)», «(14:40)» when Telegram gave no name. No verb, so no «відповів» or
 * «відповіла» guessed, and the name never declined. Tapping says nothing about who leads the chat, so the line quotes
 * the button, not a person.
 */
function byAt(by: string | null, at: string): string {
  return by ? `(${by}, ${at})` : `(${at})`;
}

/** «🔇 …», «✅ …»: what a tap changed, who tapped and when, appended to the Telegram message in place of its buttons. */
export function tapLine(action: keyof typeof TAP_BUTTONS, by: string | null, at: string): string {
  const said = `«${TAP_BUTTONS[action]}» ${byAt(by, at)}.`;
  if (action === 'm') return `🔇 ${said} AI-агент більше не відповідатиме цьому контакту. ${UNDO_MUTE}`;
  if (action === 'y') return `✅ Відповідь: ${said} AI-агент відповідатиме цьому контакту.`;
  return `🔇 Відповідь: ${said} AI-агент не відповідатиме цьому контакту. ${UNDO_MUTE}`;
}

/** The answer under the ownership question: which button, who tapped and when, and what it changed. */
export function ownershipTapLine(action: keyof typeof OWNERSHIP_BUTTONS, by: string | null, at: string): string {
  const said = `«${OWNERSHIP_BUTTONS[action]}» ${byAt(by, at)}.`;
  return action === 'y'
    ? `🔇 Відповідь: ${said}\nAI-агент не відповідатиме цьому контакту. ${UNDO_MUTE}`
    : `✅ Відповідь: ${said}\nПісля повідомлення менеджера AI-агент мовчить у цьому чаті ${RELEASED_PAUSE_MINUTES} хвилин.`;
}

/** The toast the person who tapped the ownership question sees. */
export const OWNERSHIP_TAP_TOASTS = {
  y: 'Збережено: AI-агент не відповідатиме цьому контакту',
  n: 'Збережено: AI-агент може відповідати цьому контакту',
} as const;

/** The ownership question's line about the wait while nobody answered; the answer takes it out. */
const UNANSWERED_PAUSE = 'Без відповіді AI-агент мовчатиме';

/** «Менеджер відповів…»: the team's question after a manager's first reply to a contact. */
export function ownershipQuestionText(p: { name: string | null; username: string | null; pauseHours: number; link: string | null }): string {
  const who = [p.name, p.username && `@${p.username}`].filter(Boolean).join(' ') || 'контакту без імені';
  return [
    `👤 Менеджер відповів контакту ${who}`,
    'Цей чат завжди вестиме менеджер?',
    '',
    `${UNANSWERED_PAUSE} в цьому чаті ${p.pauseHours} год після останнього повідомлення менеджера.`,
    ...(p.link ? ['', p.link] : []),
  ].join('\n');
}

/**
 * The ownership question once answered: the line about the wait without an answer goes (with the blank line before
 * it), and the answer ends the message. The question and the link stay.
 */
export function answeredOwnershipText(question: string, answer: string): string {
  const lines = question.split('\n');
  const at = lines.findIndex((line) => line.startsWith(UNANSWERED_PAUSE));
  if (at >= 0) {
    const withBlank = at > 0 && lines[at - 1].trim() === '';
    lines.splice(withBlank ? at - 1 : at, withBlank ? 2 : 1);
  }
  return `${lines.join('\n').trimEnd()}\n\n${answer}`;
}

/** «Не лід — не відповідати» under a lead card: mutes the contact. */
export function notALeadButton(customerId: string): TelegramButton {
  return { text: TAP_BUTTONS.m, data: `eg:m:${customerId}` };
}

/** «🤔 AI-агент промовчав»: the team's question about a silenced contact who seems to ask about the services. */
export function engageQuestionText(p: { name: string | null; username: string | null; words: string; link: string | null }): string {
  const who = [p.name, p.username && `@${p.username}`].filter(Boolean).join(' ') || 'Контакт';
  const said = p.words.replace(/\s+/g, ' ').trim();
  return [
    '🤔 AI-агент промовчав',
    `👤 ${who}`,
    ...(said ? [`💬 «${said.length > 300 ? `${said.slice(0, 300)}…` : said}»`] : []),
    '',
    'Схоже на запит про послуги, але AI-агент не певен, що це новий клієнт. Відповідати цьому контакту?',
    ...(p.link ? ['', p.link] : []),
  ].join('\n');
}

/** The rules' facts in one read: the contact's standing and name, and whether the agent replied here (rule 3). */
const FACTS = `
  SELECT cu.username, cu.agent_standing, cu.agent_standing_reason,
         EXISTS (SELECT 1 FROM messages m
                  WHERE m.conversation_id = $3 AND m.tenant_id = $2 AND m.role = $4
                    AND m.delivery_status IS DISTINCT FROM 'failed') AS replied,
         EXISTS (SELECT 1 FROM team_questions q WHERE q.conversation_id = $3 AND q.tenant_id = $2) AS asked_team
    FROM customers cu
   WHERE cu.id = $1 AND cu.tenant_id = $2`;

/**
 * Whom the agency agent answers at all (docs/agency-agent/stage-3a-plan.md, design.md §3.7). Called by the turn
 * runner before the model, for a profile whose runner flag `engagement` is set; a shop never gets here.
 *
 * - `decide`: the rules (`engagement-rules.ts`), then the screen (`EngagementScreen`). Silence is the default.
 * - A standing (`customers.agent_standing`) is written by the never-answer list, a team tap in Telegram and an undo in
 *   the admin; never by the contact's words or a manager's reply. Written in every mode, as state tools write.
 * - The team corrects it: «Не лід — не відповідати» under a lead card, and «Відповідати цьому контакту?» when the
 *   screen silenced someone who seems to ask about the services (live only, capped). A tap counts only from a chat
 *   the contact's store connected.
 * - A failure before the agent's first reply is silence (the runner), with a notice to us (`noticeFailure`).
 * - A manager's message in a chat (stage 3b, `managerReplied`): the pause before the agent may answer there again,
 *   and once per contact «Цей чат завжди вестиме менеджер?» (`own:` taps: `manager_owned` mutes, `manager_released`
 *   engages and releases the chat).
 */
@Injectable()
export class EngagementService implements OnModuleInit {
  private readonly logger = new Logger(EngagementService.name);
  /** When each store last got a failure notice. In memory: production is a single replica. */
  private readonly noticedAt = new Map<string, number>();

  constructor(
    private readonly dataSource: DataSource,
    private readonly telegram: TelegramService,
    private readonly leads: LeadBriefService,
    private readonly screen: EngagementScreen,
    private readonly config: ConfigService,
    /** What happened before the agent joined (stage 5a); absent in older tests. */
    private readonly backgrounds?: ContactBackgroundsService,
    private readonly firstContact?: FirstContactReader,
  ) {}

  onModuleInit(): void {
    this.telegram.onCallback('eg', (data, chatId, tap) => this.answerTap(data, chatId, tap));
    this.telegram.onCallback('own', (data, chatId, tap) => this.answerOwnershipTap(data, chatId, tap));
  }

  async decide(turn: EngagementTurn): Promise<EngagementDecision> {
    const [row]: Array<{
      username: string | null;
      agent_standing: Standing | null;
      agent_standing_reason: string | null;
      replied: boolean;
      asked_team: boolean;
    }> = await this.dataSource.query(FACTS, [turn.customerId, turn.tenantId, turn.conversationId, MessageRole.Assistant]);
    const parsed = parseAgencyConfig(turn.settings.agencyConfig);
    const config = parsed.ok ? parsed.config : null;
    const { decision, change } = applyRules({
      standing: row?.agent_standing ?? null,
      standingReason: row?.agent_standing_reason ?? null,
      username: row?.username ?? null,
      config,
      repliedBefore: !!row?.replied,
      askedTeam: !!row?.asked_team,
      words: trailingCustomerWords(turn.history),
    });
    if (change) {
      await this.writeStanding(turn.tenantId, turn.customerId, change.standing, change.standing ? change.reason : null);
    }
    if (!parsed.ok && decision?.rule === 'config_invalid') {
      this.logger.warn(`The agency config of tenant ${turn.tenantId} is invalid, so the turn stays silent: ${parsed.errors.slice(0, 3).join('; ')}`);
      return { ...decision, detail: parsed.errors.slice(0, 10).join('; ') };
    }
    // Silenced by the rules (a mute, the list, no words): nothing more is read.
    if (decision && !decision.answer) return decision;
    if (!decision && !config) return { answer: false, rule: 'config_invalid', silentReason: 'config_invalid' };

    // What happened before the agent joined (stage 5a): read once when the contact first writes, then given to the
    // screen; the agent's profile loads the same background into its turn context.
    const before = config ? await this.background(turn, config) : { view: null, fields: {} };
    if (decision) {
      // The team said to answer this contact: the agent hears it, or its own «a manager is working with them» silence
      // would undo the team's word (rule 3 may have decided first, so this goes by the standing, not the rule).
      if (row?.agent_standing === 'engage' && !change) return { ...decision, ...before.fields, note: ENGAGED_NOTE };
      return { ...decision, ...before.fields };
    }

    // 7. The screen.
    const scope = { tenantId: turn.tenantId, conversationId: turn.conversationId, customerId: turn.customerId };
    const [brief, earlier] = await Promise.all([this.leads.current(scope), this.leads.earlierSubmitted(scope)]);
    const result = await this.screen.classify({
      agencyName: turn.settings.tenantName,
      services: config!.services.map((s) => ({ title: s.title, aliases: s.aliases })),
      requestWithTeam: brief?.status === 'submitted' || !!earlier,
      history: turn.history,
      background: before.view,
    });
    const screen = {
      model: result.model,
      ms: result.ms,
      ...(result.error !== undefined && { error: result.error }),
      ...(result.asksAboutServices !== undefined && { asksAboutServices: result.asksAboutServices }),
    };
    if (!result.verdict) return { answer: false, rule: 'screen', silentReason: 'screen_failed', screen, ...before.fields };
    if (!ANSWERED_VERDICTS.has(result.verdict)) {
      return { answer: false, rule: 'screen', verdict: result.verdict, silentReason: result.verdict, screen, ...before.fields };
    }
    return {
      answer: true,
      rule: 'screen',
      verdict: result.verdict,
      screen,
      ...before.fields,
      ...(result.verdict === 'client_in_work' && { note: CLIENT_NOTE }),
    };
  }

  /**
   * The contact's background (stage 5a), for a profile with the runner flag `contactBackgrounds`: their earlier
   * conversation is read first when it is due (`FirstContactReader`: a real Instagram turn, once per contact, at most
   * 20 s), then the kept background is loaded. Never throws: without one the turn goes on as before.
   */
  private async background(
    turn: EngagementTurn,
    config: AgencyConfig,
  ): Promise<{ view: ContactBackgroundView | null; fields: Pick<EngagementDecision, 'background' | 'firstContact'> }> {
    if (!this.backgrounds || !profileRunner(turn.settings.profile)?.contactBackgrounds) return { view: null, fields: {} };
    try {
      let firstContact: EngagementDecision['firstContact'];
      if (this.firstContact) {
        const started = Date.now();
        const outcome = await this.firstContact.ensure({
          tenantId: turn.tenantId,
          customerId: turn.customerId,
          mode: turn.mode,
          source: turn.source ?? '',
          timezone: turn.settings.timezone ?? 'Europe/Kyiv',
          agency: {
            name: turn.settings.tenantName,
            services: config.services.map((s) => (s.aliases.length > 0 ? `${s.title} (${s.aliases.join(', ')})` : s.title)),
          },
        });
        if (outcome.status !== 'skipped') {
          firstContact = { status: outcome.status, ms: Date.now() - started, ...(outcome.status === 'failed' && { error: outcome.error }) };
        }
      }
      const view = await this.backgrounds.forContact(turn.tenantId, turn.customerId);
      return { view, fields: { ...(view && { background: backgroundTrace(view) }), ...(firstContact && { firstContact }) } };
    } catch (err) {
      this.logger.warn(`The background of contact ${turn.customerId} couldn't be loaded (the turn goes on): ${(err as Error).message}`);
      return { view: null, fields: {} };
    }
  }

  /** Rule 3's question on its own: the agent has a message here that wasn't a failed delivery. */
  async repliedIn(tenantId: string, conversationId: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT 1 FROM messages
        WHERE conversation_id = $1 AND tenant_id = $2 AND role = $3 AND delivery_status IS DISTINCT FROM 'failed'
        LIMIT 1`,
      [conversationId, tenantId, MessageRole.Assistant],
    );
    return rows.length > 0;
  }

  /**
   * «Відповідати цьому контакту?» to the store's Telegram chats, after a live turn the screen silenced (any verdict
   * but spam) and said the new messages ask about the agency's services, or couldn't decide at all (a failed screen
   * is no reason to lose a lead), and the contact has no standing. What the messages ask is the screen's reading, not a
   * word list. Once a week per contact, at most MAX_ENGAGE_QUESTIONS_PER_DAY contacts a day per store, claimed in one
   * UPDATE; undone when no chat got it. True when someone was asked. Never throws.
   */
  async maybeAskTeam(turn: EngagementTurn, decision: EngagementDecision): Promise<boolean> {
    try {
      if (turn.mode !== 'live' || decision.answer || decision.rule !== 'screen' || decision.verdict === 'spam') return false;
      const failed = decision.silentReason === 'screen_failed';
      if (!failed && decision.screen?.asksAboutServices !== true) return false;
      const words = trailingCustomerWords(turn.history);

      const [claimed] = returnedRows<{ id: string; username: string | null; full_name: string | null }>(
        await this.dataSource.query(
          `UPDATE customers cu SET engage_asked_at = now()
            WHERE cu.id = $1 AND cu.tenant_id = $2 AND cu.agent_standing IS NULL
              AND (cu.engage_asked_at IS NULL OR cu.engage_asked_at < now() - make_interval(days => $3))
              AND (SELECT count(*) FROM customers q
                    WHERE q.tenant_id = $2 AND q.engage_asked_at > now() - interval '1 day') < $4
            RETURNING cu.id, cu.username, cu.full_name`,
          [turn.customerId, turn.tenantId, ASK_AGAIN_AFTER_DAYS, MAX_ENGAGE_QUESTIONS_PER_DAY],
        ),
      );
      if (!claimed) return false;

      const sent = await this.telegram.askTenant(turn.tenantId, {
        text: engageQuestionText({
          name: claimed.full_name,
          username: claimed.username,
          words,
          link: this.conversationLink(turn.conversationId),
        }),
        buttons: [
          { text: TAP_BUTTONS.y, data: `eg:y:${turn.customerId}` },
          { text: TAP_BUTTONS.n, data: `eg:n:${turn.customerId}` },
        ],
      });
      if (sent === 0) {
        // No chat connected, or every send failed: a later message may ask again.
        await this.dataSource.query(`UPDATE customers SET engage_asked_at = NULL WHERE id = $1 AND tenant_id = $2`, [
          turn.customerId,
          turn.tenantId,
        ]);
        return false;
      }
      return true;
    } catch (err) {
      this.logger.warn(`Asking the team about contact ${turn.customerId} failed (non-fatal): ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * A tap on «Не лід — не відповідати» (`eg:m:`), «Так, відповідати» (`eg:y:`) or «Ні, не відповідати» (`eg:n:`).
   * Null (nothing changes) for an unknown contact or a chat the contact's store didn't connect. The line appended
   * quotes the button and names who tapped and when (`tapLine`).
   */
  async answerTap(data: string, chatId: string, tap: Pick<TelegramTap, 'by'>): Promise<string | null> {
    const match = TAP.exec(data);
    if (!match) return null;
    const action = match[1].toLowerCase() as 'm' | 'y' | 'n';
    const customerId = match[2];
    const customer = await this.tappedContact(customerId);
    if (!customer) return null;
    if (!(await this.telegram.chatIdsFor(customer.tenantId)).includes(chatId)) {
      this.logger.warn(`Engagement tap for contact ${customerId}: from chat ${chatId}, which isn't the store's`);
      return null;
    }
    if (action === 'y') {
      await this.writeStanding(customer.tenantId, customerId, 'engage', 'team_yes');
      await this.rearm(customer.tenantId, customerId);
    } else {
      await this.writeStanding(customer.tenantId, customerId, 'mute', action === 'm' ? 'team_not_lead' : 'team_no');
    }
    return tapLine(action, tap.by, clockTime(new Date(), customer.timezone));
  }

  /** The store of a contact whose button was tapped, and its timezone for the time the answer line gives. */
  private async tappedContact(customerId: string): Promise<{ tenantId: string; timezone: string } | null> {
    const [row]: Array<{ tenant_id: string; timezone: string | null }> = await this.dataSource.query(
      `SELECT cu.tenant_id, t.timezone FROM customers cu JOIN tenants t ON t.id = cu.tenant_id WHERE cu.id = $1`,
      [customerId],
    );
    return row ? { tenantId: row.tenant_id, timezone: row.timezone || 'Europe/Kyiv' } : null;
  }

  /**
   * A manager wrote in a chat from the Instagram app (stage 3b). Returns how long the agent stays out of the chat from
   * now: the store's `managerPauseHours` (6 by default), or RELEASED_PAUSE_MINUTES for a contact the team said the
   * agent may answer (`engage`). For a contact with no standing it asks the team, once per contact and at most
   * MAX_OWNERSHIP_QUESTIONS_PER_DAY contacts a day per store, «Цей чат завжди вестиме менеджер?»; not while the store
   * is paused, nor for a contact on the never-answer list. Never throws: a failure keeps the store's pause, unasked.
   */
  async managerReplied(reply: ManagerReply): Promise<{ pauseMs: number; asked: boolean }> {
    const pauseHours = managerPauseHoursOf(reply.settings.agencyConfig);
    const paused = { pauseMs: pauseHours * 60 * MINUTE_MS, asked: false };
    try {
      const [row]: Array<{ username: string | null; agent_standing: Standing | null }> = await this.dataSource.query(
        `SELECT username, agent_standing FROM customers WHERE id = $1 AND tenant_id = $2`,
        [reply.customerId, reply.tenantId],
      );
      if (!row) return paused;
      if (row.agent_standing === 'engage') return { pauseMs: RELEASED_PAUSE_MINUTES * MINUTE_MS, asked: false };
      if (row.agent_standing === 'mute' || reply.settings.operatingMode === 'paused') return paused;
      const parsed = parseAgencyConfig(reply.settings.agencyConfig);
      if (parsed.ok && row.username && onNeverAnswerList(row.username, parsed.config)) return paused;
      return { ...paused, asked: await this.askOwnership(reply, pauseHours) };
    } catch (err) {
      this.logger.warn(`After a manager's reply to contact ${reply.customerId} (non-fatal): ${(err as Error).message}`);
      return paused;
    }
  }

  /**
   * A tap on «Так, завжди менеджер» (`own:y:`: muted, `manager_owned`) or «Ні, AI-агент може відповідати» (`own:n:`:
   * engaged, `manager_released`; the contact's latest Instagram conversation is released from the manager's pause and
   * answered now when their last message is theirs and recent). Null (nothing changes) for an unknown contact or a
   * chat the contact's store didn't connect. The question is rewritten with the answer (`answeredOwnershipText`):
   * which button, who tapped and when, the line about the wait without an answer gone. When Telegram didn't send the
   * question's text, the answer is appended as a line.
   */
  async answerOwnershipTap(data: string, chatId: string, tap: Pick<TelegramTap, 'by' | 'text'>): Promise<TapOutcome> {
    const match = OWN_TAP.exec(data);
    if (!match) return null;
    const action = match[1].toLowerCase() as 'y' | 'n';
    const customerId = match[2];
    const customer = await this.tappedContact(customerId);
    if (!customer) return null;
    if (!(await this.telegram.chatIdsFor(customer.tenantId)).includes(chatId)) {
      this.logger.warn(`Ownership tap for contact ${customerId}: from chat ${chatId}, which isn't the store's`);
      return null;
    }
    if (action === 'y') {
      await this.writeStanding(customer.tenantId, customerId, 'mute', 'manager_owned');
    } else {
      await this.writeStanding(customer.tenantId, customerId, 'engage', 'manager_released');
      await this.releaseLatest(customer.tenantId, customerId);
      await this.rearm(customer.tenantId, customerId);
    }
    const answer = ownershipTapLine(action, tap.by, clockTime(new Date(), customer.timezone));
    if (!tap.text) return answer;
    return { toast: OWNERSHIP_TAP_TOASTS[action], text: answeredOwnershipText(tap.text, answer) };
  }

  /**
   * A failure before the agent's first reply in a conversation left it silent: we hear about it (store, reason, the
   * conversation's link; never the contact's words), at most once per store per 10 minutes. Never throws.
   */
  async noticeFailure(failure: { tenantId: string; conversationId: string; reason: string }): Promise<void> {
    const now = Date.now();
    const last = this.noticedAt.get(failure.tenantId);
    if (last !== undefined && now - last < NOTICE_EVERY_MS) return;
    this.noticedAt.set(failure.tenantId, now);
    try {
      const [tenant]: Array<{ name: string; slug: string }> = await this.dataSource.query(
        `SELECT name, slug FROM tenants WHERE id = $1`,
        [failure.tenantId],
      );
      const link = this.conversationLink(failure.conversationId);
      await this.telegram.notifyPlatform(
        [
          '⚠️ AI-агент агенції промовчав через збій до своєї першої відповіді',
          `🏪 «${tenant?.name ?? failure.tenantId}» (${tenant?.slug ?? '—'})`,
          `Причина: ${failure.reason}`,
          ...(link ? [link] : []),
        ].join('\n'),
      );
    } catch (err) {
      this.logger.warn(`The failure notice for tenant ${failure.tenantId} failed: ${(err as Error).message}`);
    }
  }

  /** The store's contacts with a standing, newest first, the owner's test chat left out. */
  async contacts(tenantId: string): Promise<EngagementContact[]> {
    const rows: Array<{
      id: string;
      username: string | null;
      full_name: string | null;
      standing: Standing;
      reason: StandingReason | null;
      at: Date | null;
      conversation_id: string | null;
    }> = await this.dataSource.query(
      `SELECT cu.id, cu.username, cu.full_name, cu.agent_standing AS standing, cu.agent_standing_reason AS reason,
              cu.agent_standing_at AS at,
              (SELECT c.id FROM conversations c
                WHERE c.customer_id = cu.id AND c.tenant_id = cu.tenant_id
                ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC
                LIMIT 1) AS conversation_id
         FROM customers cu
        WHERE cu.tenant_id = $1 AND cu.agent_standing IS NOT NULL AND cu.channel <> 'test'
        ORDER BY cu.agent_standing_at DESC NULLS LAST
        LIMIT $2`,
      [tenantId, MAX_LISTED_CONTACTS],
    );
    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      fullName: r.full_name,
      standing: r.standing,
      reason: r.reason,
      at: r.at,
      conversationId: r.conversation_id,
    }));
  }

  /**
   * The admin's undo: the contact's standing goes, so the rules decide again. A mute from the never-answer list isn't
   * undone here (`list`): taking the name off the list lifts it.
   */
  async clearStanding(tenantId: string, customerId: string): Promise<'cleared' | 'not_found' | 'list'> {
    const cleared = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE customers SET agent_standing = NULL, agent_standing_reason = NULL, agent_standing_at = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND agent_standing_reason IS DISTINCT FROM 'never_answer_list'
          RETURNING id`,
        [customerId, tenantId],
      ),
    );
    if (cleared.length > 0) return 'cleared';
    const [row]: Array<{ reason: string | null }> = await this.dataSource.query(
      `SELECT agent_standing_reason AS reason FROM customers WHERE id = $1 AND tenant_id = $2`,
      [customerId, tenantId],
    );
    return row ? 'list' : 'not_found';
  }

  // ─── internals ─────────────────────────────────────────────────

  private async writeStanding(
    tenantId: string,
    customerId: string,
    standing: Standing | null,
    reason: StandingReason | null,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE customers
          SET agent_standing = $3, agent_standing_reason = $4,
              agent_standing_at = CASE WHEN $3::text IS NULL THEN NULL ELSE now() END, updated_at = now()
        WHERE id = $1 AND tenant_id = $2`,
      [customerId, tenantId, standing, reason],
    );
  }

  /** Claims the ownership question for this contact (once, under the store's daily cap) and sends it. */
  private async askOwnership(reply: ManagerReply, pauseHours: number): Promise<boolean> {
    const [claimed] = returnedRows<{ id: string; username: string | null; full_name: string | null }>(
      await this.dataSource.query(
        `UPDATE customers cu SET ownership_asked_at = now()
          WHERE cu.id = $1 AND cu.tenant_id = $2 AND cu.agent_standing IS NULL AND cu.ownership_asked_at IS NULL
            AND (SELECT count(*) FROM customers q
                  WHERE q.tenant_id = $2 AND q.ownership_asked_at > now() - interval '1 day') < $3
          RETURNING cu.id, cu.username, cu.full_name`,
        [reply.customerId, reply.tenantId, MAX_OWNERSHIP_QUESTIONS_PER_DAY],
      ),
    );
    if (!claimed) return false;
    const sent = await this.telegram.askTenant(reply.tenantId, {
      text: ownershipQuestionText({
        name: claimed.full_name,
        username: claimed.username,
        pauseHours,
        link: this.conversationLink(reply.conversationId),
      }),
      buttons: [
        { text: OWNERSHIP_BUTTONS.y, data: `own:y:${reply.customerId}` },
        { text: OWNERSHIP_BUTTONS.n, data: `own:n:${reply.customerId}` },
      ],
    });
    if (sent === 0) {
      // No chat connected, or every send failed: the manager's next reply may ask again.
      await this.dataSource.query(`UPDATE customers SET ownership_asked_at = NULL WHERE id = $1 AND tenant_id = $2`, [
        reply.customerId,
        reply.tenantId,
      ]);
      return false;
    }
    return true;
  }

  /** After «Ні, AI-агент може відповідати»: the contact's latest Instagram conversation leaves the manager's pause. */
  private async releaseLatest(tenantId: string, customerId: string): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE conversations c SET status = $3, needs_handoff = false, auto_resume_at = NULL
           FROM (SELECT id FROM conversations
                  WHERE tenant_id = $1 AND customer_id = $2 AND channel = 'instagram'
                  ORDER BY last_message_at DESC NULLS LAST, created_at DESC
                  LIMIT 1) latest
          WHERE c.id = latest.id AND c.status = $4
          RETURNING c.id`,
        [tenantId, customerId, ConversationStatus.Active, ConversationStatus.HumanInControl],
      ),
    );
    return rows.length > 0;
  }

  /**
   * After «Так, відповідати»: the contact's latest Instagram conversation is answered now, when it is active and its
   * last message is theirs and under 24 hours old (Instagram's window for a reply).
   */
  private async rearm(tenantId: string, customerId: string): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE conversations c SET reply_due_at = now()
           FROM (SELECT id FROM conversations
                  WHERE tenant_id = $1 AND customer_id = $2 AND channel = 'instagram'
                  ORDER BY last_message_at DESC NULLS LAST, created_at DESC
                  LIMIT 1) latest
          WHERE c.id = latest.id AND c.status = $3
            AND (SELECT m.role = $4 AND m.created_at > now() - interval '24 hours'
                   FROM messages m
                  WHERE m.conversation_id = latest.id
                  ORDER BY m.created_at DESC, m.id DESC
                  LIMIT 1)
          RETURNING c.id`,
        [tenantId, customerId, ConversationStatus.Active, MessageRole.User],
      ),
    );
    return rows.length > 0;
  }

  private conversationLink(conversationId: string): string | null {
    const admin = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    return admin ? `${admin}/conversations/${conversationId}` : null;
  }
}
