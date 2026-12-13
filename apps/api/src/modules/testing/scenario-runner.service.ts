import { Injectable } from '@nestjs/common';
import { readFile } from 'fs/promises';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { MessageDirection, MessageRole } from '@direct-mate/shared';
import { ConversationsService } from '../conversations/conversations.service';
import { TurnRunner, TurnRunResult, OutgoingMessage, TurnHandoff } from '../conversations/turn-runner.service';
import type { MessageAttachment } from '../conversations/entities/message.entity';
import { CustomerMediaService } from '../customer-media/customer-media.service';
import type { TraceSource } from '../conversations/entities/conversation-trace.entity';
import { OrderDraftService } from '../orders/order-draft.service';
import { LeadBriefService, type LeadBriefView } from '../leads/lead-brief.service';
import { ReplyDraftsService } from '../reply-drafts/reply-drafts.service';
import { FollowUpsService } from '../follow-ups/follow-ups.service';
import { TeamQuestionsService, type TeamAnswerOutcome } from '../team-questions/team-questions.service';
import { AgentStoreSettingsService } from '../agent/store-settings.service';
import { draftForModel } from '../agent/tools/order.tools';
import type { AgentUsage, AttemptReport } from '../agent/agent.types';
import type { ScenarioBackground, SimulatorScenario } from '../../scripts/scenarios/types';
import {
  AssertionResult,
  evaluateExpect,
  implicitChecks,
  lookFor,
  mapLegacyExpect,
  TurnOutcome,
} from './scenario-assertions';
import { productsInToolOutputs, ShortlistItem, titlesMentioned } from './shortlist';
import type { ProductAttributes } from '../catalog/attributes/product-attributes';

/** Who the simulated customer is. Each caller uses its own, so runs never collide. */
export interface ScenarioIdentity {
  externalUserId: string;
  channel: string;
  channelAccountId: string;
}

export interface ScenarioTurnLog {
  turnIndex: number;
  conversationId: string;
  message: string;
  mediaReference?: { mediaId: string; type: string };
  advanceHours?: number;
  status: TurnRunResult['status'];
  messages: OutgoingMessage[];
  handoff: TurnHandoff | null;
  toolCalls: Array<{ attempt: number; toolName: string; input: unknown }>;
  attempts: AttemptReport[];
  draft: ReturnType<typeof draftForModel>;
  orderPlaced: boolean;
  paymentDetailsSent: boolean;
  /** Why a `silent` turn sent nothing (agency). */
  silentReason?: string;
  /** The agency's engagement rule that decided the turn, and the screen's verdict when it ran. */
  engagement?: { rule: string; verdict?: string };
  /** The conversation's lead brief after the turn (agency stores). */
  lead?: LeadBriefView | null;
  /** The team's card for a brief this turn submitted: returned, not sent, in demo mode. */
  leadCard?: string;
  /** The team's «➕ Доповнення до заявки» this turn (returned, not sent, in demo mode). */
  leadUpdate?: string;
  /** The question this turn put to the agency's team: recorded, not sent (demo mode), with its Telegram message. */
  teamQuestion?: { number: number; question: string; text: string };
  /** What this turn passed to the agency's team about a current client: recorded, not sent (demo mode), as the team gets it. */
  teamNotice?: { note: string; text: string };
  /**
   * A `teamAnswer` turn: the team's «/answer …», the bot's answer in Telegram, what it did and kept, and whether the
   * agent's follow-up turn ran (its status and messages are this log's).
   */
  team?: {
    message: string;
    reply: string;
    action: string;
    kept: Array<{ number: number; scope: string; text: string }>;
    followUp: boolean;
  };
  /** The team's answers (by question №) the agent passed on in this turn. */
  relayed?: number[];
  /** Hybrid mode: the reply was held as this draft; `card` is what the team would get in Telegram. */
  held?: { round: number; card: string };
  /**
   * Hybrid mode, a turn the team took: its plain reply to the card (`feedback`, then the bot's answer in Telegram and
   * the rework, logged as `held`), or its «Надіслати» (`approved`: the turn's messages are what the contact gets).
   */
  review?: { feedback?: string; reply?: string; approved?: boolean };
  /** The turn came from the second simulated contact. */
  secondContact?: boolean;
  /** A reminder turn (stage 7): how the reminder ended (`sent`, `silent`, `drafted`, `failed`). */
  followUp?: string;
  /** Products the bot offered this turn, with their attributes. */
  shortlist: ShortlistItem[];
  /** The facts the turn expected, checked; one that doesn't match is a flag (where to look first), not a verdict. */
  assertions: AssertionResult[];
  /** What a reader should look for: the turn's note and its wording fields, in plain words (`lookFor`). */
  lookFor: string[];
  /** Legacy assertion fields this turn had that check routes, not outcomes. */
  legacyDropped: string[];
  model: string | null;
  usage: AgentUsage | null;
  durationMs: number;
  traceId: string;
}

export class TenantNotFoundError extends Error {
  constructor(readonly tenantIdOrSlug: string) {
    super(`Scenario tenantId/slug "${tenantIdOrSlug}" not found in tenants table`);
    this.name = 'TenantNotFoundError';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The second simulated contact of a run (`SimulatorTurn.secondContact`): another customer of the same store. */
export function secondIdentity(identity: ScenarioIdentity): ScenarioIdentity {
  return { ...identity, externalUserId: `${identity.externalUserId}-2` };
}

/**
 * Runs a simulator scenario through the same turn runner real messages use,
 * in demo mode: orders are really placed and payment details really claimed,
 * so assertions read the database, not engine memory. Shared by the CLI
 * (`npm run simulate`) and the admin Simulator page.
 *
 * Each turn finds or creates the conversation like an inbound message does, so
 * conversation boundaries apply; `advanceHours` moves the clock to test them.
 * Applying a scenario's `flowConfigOverride` is left to the caller, which owns
 * the restore-on-crash policy.
 */
@Injectable()
export class ScenarioRunner {
  constructor(
    private readonly dataSource: DataSource,
    private readonly conversations: ConversationsService,
    private readonly turnRunner: TurnRunner,
    private readonly drafts: OrderDraftService,
    private readonly storeSettings: AgentStoreSettingsService,
    private readonly media: CustomerMediaService,
    private readonly leads: LeadBriefService,
    private readonly teamQuestions: TeamQuestionsService,
    private readonly replyDrafts: ReplyDraftsService,
    private readonly followUps: FollowUpsService,
  ) {}

  async resolveTenantId(tenantIdOrSlug: string): Promise<string> {
    if (UUID_RE.test(tenantIdOrSlug)) return tenantIdOrSlug;
    const rows: Array<{ id: string }> = await this.dataSource.query(`SELECT id FROM tenants WHERE slug = $1 LIMIT 1`, [
      tenantIdOrSlug,
    ]);
    if (rows.length === 0) throw new TenantNotFoundError(tenantIdOrSlug);
    return rows[0].id;
  }

  /** `scenario.tenantId` must already be resolved to a UUID. */
  async run(
    scenario: SimulatorScenario,
    identity: ScenarioIdentity,
    opts: {
      source: TraceSource;
      modelOverride?: string;
      catalogPrompt?: 'list' | 'overview';
      onTurn?: (log: ScenarioTurnLog) => void;
    },
  ): Promise<ScenarioTurnLog[]> {
    const tenantId = scenario.tenantId;
    const second = secondIdentity(identity);
    await this.cleanup(tenantId, identity);
    await this.cleanup(tenantId, second);
    if (scenario.contact) await this.setContact(tenantId, identity, scenario.contact);
    if (scenario.seedHistory) await this.seedHistory(tenantId, identity, scenario.seedHistory);
    const logs: ScenarioTurnLog[] = [];
    /** Each contact's conversation of their previous turn: a different one means an idle gap opened a new one. */
    const previous = new Map<string, string>();
    /** Facts the team's answers kept in this run: the demo store would otherwise show them in every chat. */
    const keptFacts: string[] = [];

    try {
      for (const [index, turn] of scenario.turns.entries()) {
        const who = turn.secondContact ? second : identity;
        if (turn.advanceHours) {
          await this.advanceClock(tenantId, identity, turn.advanceHours);
          await this.advanceClock(tenantId, second, turn.advanceHours);
        }
        if (turn.teamAnswer !== undefined) {
          const log = await this.teamTurn(scenario, index, turn, who, opts, previous, keptFacts);
          logs.push(log);
          opts.onTurn?.(log);
          continue;
        }
        if (turn.teamFeedback !== undefined || turn.approve) {
          const log = await this.reviewTurn(scenario, index, turn, who, opts, previous);
          logs.push(log);
          opts.onTurn?.(log);
          continue;
        }
        if (turn.followUp) {
          const log = await this.followUpTurn(scenario, index, turn, who, opts, previous);
          logs.push(log);
          opts.onTurn?.(log);
          continue;
        }
        const log = await this.contactTurn(scenario, index, turn, who, opts, previous);
        logs.push(log);
        opts.onTurn?.(log);
      }
    } finally {
      // The rows, and a store-wide answer's line in the demo store's notes.
      await this.teamQuestions.dropFacts(tenantId, keptFacts);
    }
    return logs;
  }

  /** A contact's message, saved as Instagram intake saves it, and the agent's turn. */
  private async contactTurn(
    scenario: SimulatorScenario,
    index: number,
    turn: SimulatorScenario['turns'][number],
    who: ScenarioIdentity,
    opts: { source: TraceSource; modelOverride?: string; catalogPrompt?: 'list' | 'overview' },
    previous: Map<string, string>,
  ): Promise<ScenarioTurnLog> {
    const tenantId = scenario.tenantId;
    const customer = await this.conversations.findOrCreateCustomer(tenantId, who.channel, who.externalUserId);
    const { conversation } = await this.conversations.findOrCreateConversation(
      tenantId,
      customer.id,
      who.channel,
      who.channelAccountId,
    );

    const texts = turn.message === undefined ? [] : Array.isArray(turn.message) ? turn.message : [turn.message];
    const save = (text: string, attachments: MessageAttachment[] | null) =>
      this.conversations.saveMessage(
        conversation.id,
        tenantId,
        MessageDirection.Inbound,
        MessageRole.User,
        text,
        undefined,
        null,
        attachments,
      );

    const photo = turn.image ? await this.storeImage(tenantId, turn.image) : null;
    if (photo) await save('', [photo]);
    let mediaReference = await this.resolveMedia(tenantId, turn);
    const attachment = mediaReference ? await this.media.attachmentFor(tenantId, mediaReference) : null;
    if (!mediaReference && photo?.url) mediaReference = { type: 'customer_photo', mediaId: photo.url };
    for (const [i, text] of texts.entries()) {
      const isLast = i === texts.length - 1;
      await save(text, isLast && attachment ? [attachment] : null);
    }

    const started = Date.now();
    const result = await this.turnRunner.run({
      tenantId,
      conversationId: conversation.id,
      mode: 'demo',
      source: opts.source,
      mediaReference,
      modelOverride: opts.modelOverride,
      catalogPrompt: opts.catalogPrompt,
      // A store in hybrid mode: the reply is held as a draft, and the team's turns decide what becomes of it.
      ...(scenario.hybrid && { hold: true }),
    });

    const before = previous.get(who.externalUserId);
    previous.set(who.externalUserId, conversation.id);
    return this.turnLog(scenario, index, turn, {
      conversationId: conversation.id,
      customerId: customer.id,
      message: texts.join('\n'),
      mediaReference,
      result,
      newConversation: before !== undefined && before !== conversation.id,
      started,
    });
  }

  /**
   * The team's «/answer …» (`teamAnswer`), through the same service code as the Telegram command, in demo mode and
   * pinned to the contact's open question (as a reply to its message in Telegram pins it). When the answer is to be
   * passed on, the agent's follow-up turn runs at once (live, the Instagram poller would run it).
   */
  private async teamTurn(
    scenario: SimulatorScenario,
    index: number,
    turn: SimulatorScenario['turns'][number],
    who: ScenarioIdentity,
    opts: { source: TraceSource; modelOverride?: string; catalogPrompt?: 'list' | 'overview' },
    previous: Map<string, string>,
    keptFacts: string[],
  ): Promise<ScenarioTurnLog> {
    const tenantId = scenario.tenantId;
    const conversationId = previous.get(who.externalUserId);
    if (!conversationId) throw new Error(`Turn ${index + 1}: a teamAnswer turn needs an earlier turn from the same contact`);
    const [row]: Array<{ customer_id: string }> = await this.dataSource.query(
      `SELECT customer_id FROM conversations WHERE id = $1 AND tenant_id = $2`,
      [conversationId, tenantId],
    );
    const started = Date.now();
    const team = await this.teamQuestions.answerFromTeam({ tenantId, text: turn.teamAnswer ?? '', mode: 'demo', conversationId });
    keptFacts.push(...team.kept.filter((k) => !k.moved).map((k) => k.id));
    const result = team.relayConversationId
      ? await this.turnRunner.run({
          tenantId,
          conversationId: team.relayConversationId,
          mode: 'demo',
          source: opts.source,
          modelOverride: opts.modelOverride,
          catalogPrompt: opts.catalogPrompt,
        })
      : null;
    return this.turnLog(scenario, index, turn, {
      conversationId,
      customerId: row?.customer_id ?? '',
      message: `/answer ${turn.teamAnswer ?? ''}`.trim(),
      mediaReference: undefined,
      result,
      newConversation: false,
      started,
      team,
    });
  }

  /**
   * Hybrid mode: the team's turn on the contact's open draft, through the same service code as the tap and the reply
   * in Telegram, in demo mode. `teamFeedback`: the draft waits for its rework and the rework turn runs at once (live,
   * the Instagram poller would run it). `approve`: the draft is committed and its messages are the turn's.
   */
  private async reviewTurn(
    scenario: SimulatorScenario,
    index: number,
    turn: SimulatorScenario['turns'][number],
    who: ScenarioIdentity,
    opts: { source: TraceSource; modelOverride?: string; catalogPrompt?: 'list' | 'overview' },
    previous: Map<string, string>,
  ): Promise<ScenarioTurnLog> {
    const tenantId = scenario.tenantId;
    const conversationId = previous.get(who.externalUserId);
    if (!conversationId) throw new Error(`Turn ${index + 1}: a team turn needs an earlier turn from the same contact`);
    const [row]: Array<{ customer_id: string }> = await this.dataSource.query(
      `SELECT customer_id FROM conversations WHERE id = $1 AND tenant_id = $2`,
      [conversationId, tenantId],
    );
    const draft = await this.replyDrafts.openDraft(tenantId, conversationId);
    if (!draft) throw new Error(`Turn ${index + 1}: no draft is open for this contact (is the scenario \`hybrid\`, and did the turn before hold a reply?)`);
    const started = Date.now();
    let result: TurnRunResult | null = null;
    let review: NonNullable<ScenarioTurnLog['review']>;
    if (turn.approve) {
      const { toast } = await this.replyDrafts.approve(draft, 'Команда');
      result = await this.turnRunner.sendDraft({ tenantId, conversationId, draftId: draft.id, source: opts.source });
      review = { approved: true, reply: toast };
    } else {
      const reply = await this.replyDrafts.feedback(draft, turn.teamFeedback ?? '', 'Команда');
      const after = await this.replyDrafts.openDraft(tenantId, conversationId);
      // The feedback was taken only if the draft now waits for its rework (the limit, or a draft already sent, refuses).
      if (after?.status === 'rework') {
        result = await this.turnRunner.run({
          tenantId,
          conversationId,
          mode: 'demo',
          source: opts.source,
          modelOverride: opts.modelOverride,
          catalogPrompt: opts.catalogPrompt,
          hold: true,
          revise: { draftId: draft.id },
        });
        // A rework that ended without a reply to approve closes its draft, as the channel does.
        if (result.status === 'silent' || result.status === 'handed_off') {
          const into = result.status === 'handed_off' ? 'handoff' : result.silentReason === 'waiting_for_team' ? 'question' : 'silence';
          await this.replyDrafts.reworkEnded(tenantId, draft.id, into);
        }
      }
      review = { feedback: turn.teamFeedback ?? '', reply };
    }
    return this.turnLog(scenario, index, turn, {
      conversationId,
      customerId: row?.customer_id ?? '',
      message: turn.approve ? '«Надіслати»' : (turn.teamFeedback ?? ''),
      mediaReference: undefined,
      result,
      newConversation: false,
      started,
      review,
    });
  }

  /**
   * A reminder (stage 7): the contact went quiet after the agent's message, and the check marks the conversation due one
   * (demo mode, whatever the store's setting and the clock). The reminder turn runs at once (live, the Instagram poller
   * would run it), held in a hybrid scenario.
   */
  private async followUpTurn(
    scenario: SimulatorScenario,
    index: number,
    turn: SimulatorScenario['turns'][number],
    who: ScenarioIdentity,
    opts: { source: TraceSource; modelOverride?: string; catalogPrompt?: 'list' | 'overview' },
    previous: Map<string, string>,
  ): Promise<ScenarioTurnLog> {
    const tenantId = scenario.tenantId;
    const conversationId = previous.get(who.externalUserId);
    if (!conversationId) throw new Error(`Turn ${index + 1}: a followUp turn needs an earlier turn from the same contact`);
    const [row]: Array<{ customer_id: string }> = await this.dataSource.query(
      `SELECT customer_id FROM conversations WHERE id = $1 AND tenant_id = $2`,
      [conversationId, tenantId],
    );
    const due = await this.followUps.markDueForTest(tenantId, conversationId);
    if (!due) throw new Error(`Turn ${index + 1}: no reminder to send (the agent's message isn't the last one, or the conversation had one)`);
    const started = Date.now();
    const result = await this.turnRunner.run({
      tenantId,
      conversationId,
      mode: 'demo',
      source: opts.source,
      modelOverride: opts.modelOverride,
      catalogPrompt: opts.catalogPrompt,
      ...(scenario.hybrid && { hold: true }),
    });
    return this.turnLog(scenario, index, turn, {
      conversationId,
      customerId: row?.customer_id ?? '',
      message: '(нагадування: клієнт мовчить)',
      mediaReference: undefined,
      result,
      newConversation: false,
      started,
    });
  }

  /** One turn's log: what it produced, read back from the database, with its facts checked. */
  private async turnLog(
    scenario: SimulatorScenario,
    index: number,
    turn: SimulatorScenario['turns'][number],
    t: {
      conversationId: string;
      customerId: string;
      message: string;
      mediaReference: { mediaId: string; type: string } | undefined;
      /** Null for the team's answer when the agent had nothing to pass on. */
      result: TurnRunResult | null;
      newConversation: boolean;
      started: number;
      team?: TeamAnswerOutcome;
      review?: NonNullable<ScenarioTurnLog['review']>;
    },
  ): Promise<ScenarioTurnLog> {
    const result: TurnRunResult = t.result ?? {
      status: 'skipped',
      messages: [],
      handoff: null,
      committed: { orderId: null, paymentDetailsSent: false },
      agent: null,
      traceId: '',
    };
    const relayed = result.committed.teamAnswersRelayed ?? [];
    const outcome = {
      ...(await this.outcome(scenario.tenantId, t.conversationId, t.customerId, result)),
      newConversation: t.newConversation,
      teamQuestion: result.committed.teamQuestion ? { number: result.committed.teamQuestion.number } : null,
      teamNotice: result.committed.teamNotice ? { note: result.committed.teamNotice.note } : null,
      teamTurn: t.team
        ? { action: t.team.action, followUp: t.result !== null, relayed: relayed.length > 0, kept: t.team.kept }
        : null,
    };
    const { expect, dropped } = mapLegacyExpect(turn.expect ?? {});
    return {
      turnIndex: index,
      conversationId: t.conversationId,
      message: t.message,
      ...(t.mediaReference && { mediaReference: t.mediaReference }),
      ...(turn.advanceHours && { advanceHours: turn.advanceHours }),
      ...(turn.secondContact && { secondContact: true }),
      status: result.status,
      messages: result.messages,
      handoff: result.handoff,
      toolCalls: (result.agent?.steps ?? []).flatMap((s) =>
        s.toolCalls.map((c) => ({ attempt: s.attempt, toolName: c.toolName, input: c.input })),
      ),
      attempts: result.agent?.attempts ?? [],
      draft: draftForModel(outcome.draft),
      orderPlaced: outcome.orderPlaced,
      paymentDetailsSent: outcome.paymentDetailsSent,
      ...(result.silentReason && { silentReason: result.silentReason }),
      ...(result.engagement && { engagement: result.engagement }),
      ...(outcome.lead && { lead: outcome.lead }),
      ...(result.committed.leadCard && { leadCard: result.committed.leadCard }),
      ...(result.committed.leadUpdate && { leadUpdate: result.committed.leadUpdate }),
      ...(result.committed.teamQuestion && { teamQuestion: result.committed.teamQuestion }),
      ...(result.committed.teamNotice && { teamNotice: result.committed.teamNotice }),
      ...(t.team && {
        team: {
          message: t.message,
          reply: t.team.reply,
          action: t.team.action,
          kept: t.team.kept.map((k) => ({ number: k.number, scope: k.scope, text: k.text })),
          followUp: t.result !== null,
        },
      }),
      ...(relayed.length > 0 && { relayed }),
      ...(result.draft && { held: { round: result.draft.round, card: result.draft.card } }),
      ...(t.review && { review: t.review }),
      ...(outcome.followUp && turn.followUp && { followUp: outcome.followUp }),
      shortlist: outcome.shortlist ?? [],
      assertions: [...evaluateExpect(expect, outcome), ...implicitChecks(outcome, expect)],
      lookFor: lookFor(expect, turn.expect?.note),
      legacyDropped: dropped,
      model: result.agent?.model ?? null,
      usage: result.agent?.usage ?? null,
      durationMs: Date.now() - t.started,
      traceId: result.traceId,
    };
  }

  /** Delete everything the simulated customer left behind in this tenant. */
  async cleanup(tenantId: string, identity: ScenarioIdentity): Promise<void> {
    const conversations = `SELECT conv.id FROM conversations conv
      JOIN customers cust ON conv.customer_id = cust.id
      WHERE cust.external_user_id = $1 AND cust.tenant_id = $2`;
    const params = [identity.externalUserId, tenantId];
    const photos: Array<{ url: string }> = await this.dataSource.query(
      `SELECT a->>'url' AS url FROM messages m
         CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(m.attachments) = 'array' THEN m.attachments ELSE '[]'::jsonb END) a
        WHERE m.conversation_id IN (${conversations}) AND a->>'url' IS NOT NULL`,
      params,
    );
    await this.media.remove(photos.map((p) => p.url));
    await this.dataSource.query(
      `DELETE FROM orders WHERE checkout_session_id IN (
         SELECT id FROM checkout_sessions WHERE conversation_id IN (${conversations}))`,
      params,
    );
    await this.dataSource.query(`DELETE FROM checkout_sessions WHERE conversation_id IN (${conversations})`, params);
    await this.dataSource.query(`DELETE FROM lead_briefs WHERE conversation_id IN (${conversations})`, params);
    // The team's facts from these conversations or about this contact (a run killed before its own cleanup), then the
    // questions: a store fact a scenario kept would reach every chat of the store.
    const facts: Array<{ id: string }> = await this.dataSource.query(
      `SELECT id FROM team_facts
        WHERE tenant_id = $2
          AND (conversation_id IN (${conversations})
               OR customer_id IN (SELECT id FROM customers WHERE external_user_id = $1 AND tenant_id = $2)
               OR question_id IN (SELECT id FROM team_questions WHERE conversation_id IN (${conversations})))`,
      params,
    );
    await this.teamQuestions.dropFacts(tenantId, facts.map((f) => f.id));
    await this.dataSource.query(`DELETE FROM team_questions WHERE conversation_id IN (${conversations})`, params);
    await this.dataSource.query(`DELETE FROM team_notices WHERE conversation_id IN (${conversations})`, params);
    // A background a scenario seeded for this contact (stage 5a).
    await this.dataSource.query(`DELETE FROM contact_backgrounds WHERE external_user_id = $1 AND tenant_id = $2`, params);
    await this.dataSource.query(`DELETE FROM messages WHERE conversation_id IN (${conversations})`, params);
    await this.dataSource.query(`DELETE FROM conversation_state WHERE conversation_id IN (${conversations})`, params);
    await this.dataSource.query(
      `DELETE FROM conversations WHERE customer_id IN (
         SELECT id FROM customers WHERE external_user_id = $1 AND tenant_id = $2)`,
      params,
    );
    await this.dataSource.query(`DELETE FROM customers WHERE external_user_id = $1 AND tenant_id = $2`, params);
  }

  /** The simulated contact's username and standing, as a team tap would leave it (`contact`). */
  private async setContact(
    tenantId: string,
    identity: ScenarioIdentity,
    contact: NonNullable<SimulatorScenario['contact']>,
  ): Promise<void> {
    const customer = await this.conversations.findOrCreateCustomer(tenantId, identity.channel, identity.externalUserId);
    const standing = contact.standing ?? null;
    const reason = standing ? (contact.reason ?? (standing === 'mute' ? 'team_no' : 'team_yes')) : null;
    await this.dataSource.query(
      `UPDATE customers
          SET username = COALESCE($3, username), agent_standing = $4, agent_standing_reason = $5,
              agent_standing_at = CASE WHEN $4::text IS NULL THEN NULL ELSE now() END
        WHERE id = $1 AND tenant_id = $2`,
      [customer.id, tenantId, contact.username ?? null, standing, reason],
    );
    if (contact.background) await this.seedBackground(tenantId, identity, contact.username ?? null, contact.background);
  }

  /**
   * The contact's conversation before the agent joined (`contact.background`, stage 5a), kept as the setup's read
   * would have kept it: read a day ago, their last message then `lastMessageDaysAgo` days ago.
   */
  private async seedBackground(
    tenantId: string,
    identity: ScenarioIdentity,
    username: string | null,
    background: ScenarioBackground,
  ): Promise<void> {
    const days = background.lastMessageDaysAgo ?? 30;
    await this.dataSource.query(
      `INSERT INTO contact_backgrounds
         (tenant_id, channel, external_user_id, username, kind, stage, waiting_on, last_from, summary, agreed, open_items,
          last_message_at, thread_updated_at, messages_read, source, model, read_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb,
               now() - make_interval(days => $12), now() - make_interval(days => $12), 0, 'batch', 'scenario', now() - interval '1 day')
       ON CONFLICT (tenant_id, channel, external_user_id) DO UPDATE SET
         username = EXCLUDED.username, kind = EXCLUDED.kind, stage = EXCLUDED.stage, waiting_on = EXCLUDED.waiting_on,
         last_from = EXCLUDED.last_from, summary = EXCLUDED.summary, agreed = EXCLUDED.agreed, open_items = EXCLUDED.open_items,
         last_message_at = EXCLUDED.last_message_at, thread_updated_at = EXCLUDED.thread_updated_at, source = EXCLUDED.source,
         model = EXCLUDED.model, read_at = EXCLUDED.read_at, hidden_at = NULL, updated_at = now()`,
      [
        tenantId,
        identity.channel,
        identity.externalUserId,
        username,
        background.kind,
        background.stage ?? null,
        background.waitingOn ?? null,
        background.waitingOn === 'agency' ? 'contact' : 'agency',
        background.summary ?? null,
        JSON.stringify(background.agreed ?? []),
        JSON.stringify(background.open ?? []),
        days,
      ],
    );
  }

  /**
   * Messages already in the Direct (`seedHistory`), saved like the ones they stand for, then moved back in time: past
   * the idle cut-off they are an earlier conversation, which the first turn closes; within it, the same one.
   */
  private async seedHistory(
    tenantId: string,
    identity: ScenarioIdentity,
    seed: NonNullable<SimulatorScenario['seedHistory']>,
  ): Promise<void> {
    const customer = await this.conversations.findOrCreateCustomer(tenantId, identity.channel, identity.externalUserId);
    const { conversation } = await this.conversations.findOrCreateConversation(
      tenantId,
      customer.id,
      identity.channel,
      identity.channelAccountId,
    );
    for (const message of seed.messages) {
      const [direction, role] =
        message.from === 'contact'
          ? [MessageDirection.Inbound, MessageRole.User]
          : [MessageDirection.Outbound, message.from === 'manager' ? MessageRole.Manager : MessageRole.Assistant];
      await this.conversations.saveMessage(
        conversation.id,
        tenantId,
        direction,
        role,
        message.text,
        undefined,
        message.from === 'agent' ? { kind: 'reply' } : null,
      );
    }
    await this.advanceClock(tenantId, identity, seed.hoursAgo);
  }

  /** Shift the simulated customer's whole history back in time. */
  private async advanceClock(tenantId: string, identity: ScenarioIdentity, hours: number): Promise<void> {
    const conversations = `SELECT conv.id FROM conversations conv
      JOIN customers cust ON conv.customer_id = cust.id
      WHERE cust.external_user_id = $1 AND cust.tenant_id = $2`;
    const params = [identity.externalUserId, tenantId, hours];
    const back = `- make_interval(hours => $3)`;
    await this.dataSource.query(
      `UPDATE messages SET created_at = created_at ${back} WHERE conversation_id IN (${conversations})`,
      params,
    );
    await this.dataSource.query(
      `UPDATE conversations SET created_at = created_at ${back}, last_message_at = last_message_at ${back}
        WHERE id IN (${conversations})`,
      params,
    );
    await this.dataSource.query(
      `UPDATE orders SET created_at = created_at ${back} WHERE checkout_session_id IN (
         SELECT id FROM checkout_sessions WHERE conversation_id IN (${conversations}))`,
      params,
    );
    await this.dataSource.query(
      `UPDATE checkout_sessions SET created_at = created_at ${back}, updated_at = updated_at ${back}
        WHERE conversation_id IN (${conversations})`,
      params,
    );
    await this.dataSource.query(
      `UPDATE team_questions SET asked_at = asked_at ${back}, answered_at = answered_at ${back}
        WHERE conversation_id IN (${conversations})`,
      params,
    );
    await this.dataSource.query(
      `UPDATE team_notices SET created_at = created_at ${back} WHERE conversation_id IN (${conversations})`,
      params,
    );
  }

  /** A scenario photo: a file under test-assets/ or a URL, stored like an inbound Instagram photo. */
  private async storeImage(tenantId: string, image: string): Promise<MessageAttachment> {
    if (/^https?:\/\//i.test(image)) return this.media.storeFromUrl(tenantId, image);
    return this.media.storeFromBuffer(tenantId, await readFile(resolve(process.cwd(), 'test-assets', image)));
  }

  /**
   * `resolveMediaFromLinkedProduct` points a customer photo at the newest
   * product-linked media URL, so photo matching compares an image with itself.
   */
  private async resolveMedia(
    tenantId: string,
    turn: SimulatorScenario['turns'][number],
  ): Promise<{ mediaId: string; type: string } | undefined> {
    const ref = turn.mediaReference;
    if (!ref || !turn.resolveMediaFromLinkedProduct || ref.type !== 'customer_photo') return ref;
    const rows: Array<{ media_url: string }> = await this.dataSource.query(
      `SELECT media_url FROM instagram_media_mappings
        WHERE tenant_id = $1 AND product_id IS NOT NULL AND media_url IS NOT NULL
        ORDER BY created_at DESC LIMIT 1`,
      [tenantId],
    );
    return rows[0]?.media_url ? { ...ref, mediaId: rows[0].media_url } : ref;
  }

  private async outcome(
    tenantId: string,
    conversationId: string,
    customerId: string,
    result: TurnRunResult,
  ): Promise<Omit<TurnOutcome, 'newConversation'>> {
    const settings = await this.storeSettings.load(tenantId);
    const draft = await this.drafts.getCurrentDraft({ tenantId, conversationId, customerId }, settings.checkoutFields);
    const placed = await this.dataSource.query(
      `SELECT 1 FROM orders o JOIN checkout_sessions s ON s.id = o.checkout_session_id
        WHERE s.conversation_id = $1 LIMIT 1`,
      [conversationId],
    );
    const lastAttempt = result.agent?.attempts.at(-1);
    const replySent = result.messages.some((m) => m.kind === 'reply');
    const lead = await this.leads.current({ tenantId, conversationId, customerId });
    const [followUp]: Array<{ status: string }> = await this.dataSource.query(
      `SELECT status FROM follow_ups WHERE conversation_id = $1`,
      [conversationId],
    );
    return {
      status: result.status,
      followUp: followUp?.status ?? null,
      silentReason: result.silentReason ?? null,
      engagementRule: result.engagement?.rule ?? null,
      engagementVerdict: result.engagement?.verdict ?? null,
      lead,
      leadUpdate: result.committed.leadUpdate ?? null,
      messages: result.messages,
      handoff: result.handoff,
      toolCalls: (result.agent?.steps ?? []).flatMap((s) => s.toolCalls.map((c) => c.toolName)),
      draft,
      orderPlaced: placed.length > 0,
      paymentDetailsSent: !!draft?.paymentDetailsSentAt,
      finalStyle: replySent ? lastAttempt?.style ?? [] : [],
      shortlist: await this.shortlist(tenantId, result),
    };
  }

  /**
   * What the bot offered: products a tool returned this turn that the reply
   * names, plus products shown in photos.
   */
  private async shortlist(tenantId: string, result: TurnRunResult): Promise<ShortlistItem[]> {
    const agent = result.agent;
    if (!agent) return [];
    const reply = result.messages
      .filter((m) => m.kind === 'reply')
      .map((m) => m.text)
      .join('\n');
    const known = productsInToolOutputs(agent.steps.flatMap((s) => s.toolResults.map((r) => r.output)));
    const named = new Set(titlesMentioned(reply, [...known.values()]));
    const via = new Map<string, ShortlistItem['via']>();
    for (const [ref, title] of known) if (named.has(title)) via.set(ref, 'named');
    for (const effect of agent.effects) {
      if (effect.type !== 'show_products') continue;
      for (const image of effect.images) {
        const ref = image.productId.slice(0, 8);
        via.set(ref, via.get(ref)?.startsWith('named') ? 'named+photo' : 'photo');
      }
    }
    if (via.size === 0) return [];

    const rows: Array<{ id: string; title: string; category: string | null; attributes: ProductAttributes | null }> =
      await this.dataSource.query(
        `SELECT id, title, category, attributes FROM products
          WHERE tenant_id = $1 AND LEFT(id::text, 8) = ANY($2)`,
        [tenantId, [...via.keys()]],
      );
    return rows.map((r) => ({
      ref: r.id.slice(0, 8),
      title: r.title,
      category: r.category,
      attributes: r.attributes ?? {},
      via: via.get(r.id.slice(0, 8))!,
    }));
  }
}
