import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { ConversationStatus, MessageDirection, MessageRole } from '@direct-mate/shared';
import { returnedRows } from '../../common/db';
import { AgentService, trailingCustomerText } from '../agent/agent.service';
import { AgentStoreSettings, AgentStoreSettingsService } from '../agent/store-settings.service';
import { productsInReply } from '../agent/turn-products';
import type { AgentHistoryEntry, AgentSilence, AgentTurnResult, LeadChanges, StagedEffect } from '../agent/agent.types';
import { profileRunner } from '../agent/profiles/agent-profile';
import {
  leadCardParams,
  leadUpdateParams,
  type LeadCardParams,
  type LeadUpdateParams,
} from '../agent/profiles/agency/agency-brief';
import {
  announcesAi,
  drawReplyDelaySeconds,
  findService,
  parseAgencyConfig,
  replyDelayRangeOf,
} from '../agent/profiles/agency/agency-config';
import { LeadBriefService } from '../leads/lead-brief.service';
import { OrderDraftService } from '../orders/order-draft.service';
import { OrdersService } from '../orders/orders.service';
import { Order } from '../orders/entities/order.entity';
import { TelegramService } from '../notifications/telegram.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { ContentMediaService } from '../content-media/content-media.service';
import { VoiceMessagesService } from '../customer-media/voice-messages.service';
import { ContentLinksService } from '../channels/instagram/content-links.service';
import { ContentQuestionsService } from '../channels/instagram/content-questions.service';
import { TeamQuestionsService } from '../team-questions/team-questions.service';
import { ReplyDraftsService, type ClaimedDraft, type CreatedDraft } from '../reply-drafts/reply-drafts.service';
import { clockTime, extraLines } from '../reply-drafts/reply-drafts-text';
import { FollowUpsService, type PendingFollowUp } from '../follow-ups/follow-ups.service';
import { ConversationsService } from './conversations.service';
import { ConversationTracesService } from './conversation-traces.service';
import { HistoryBuilder } from './history.builder';
import { MediaContextResolver, MediaReference } from './media-context.resolver';
import { EngagementService, notALeadButton, type EngagementDecision } from './engagement/engagement.service';
import type { TraceSource } from './entities/conversation-trace.entity';
import type { MessageAttachment } from './entities/message.entity';

/**
 * - `live`: every effect, including outside the system (Telegram, n8n order
 *   sync, manager notifications). Sending to the channel is the caller's job.
 * - `demo`: database effects only — orders are placed and payment details
 *   claimed, so the conversation's state stays true, but nothing leaves the
 *   system and a handoff doesn't pause the conversation. The demo widget, the
 *   simulator and dev tools use it.
 * - `dry_run`: nothing is committed; the composed messages and staged effects
 *   are returned and traced. Learning (shadow) mode uses it.
 */
export type TurnMode = 'live' | 'demo' | 'dry_run';

export interface TurnRunInput {
  tenantId: string;
  conversationId: string;
  mode: TurnMode;
  source: TraceSource;
  /**
   * What to match against the catalog. Omitted: whatever the customer's new
   * messages carry (photos, story and post replies, shared posts).
   */
  mediaReference?: MediaReference | null;
  modelOverride?: string;
  /** Catalog in the prompt for this turn only (simulator comparison runs). */
  catalogPrompt?: 'list' | 'overview';
  /** Answer even though the store is paused: the owner trying their bot before turning it on. */
  ignorePause?: boolean;
  /** Discard the reply if the customer wrote again while it was being prepared (Instagram). */
  supersede?: boolean;
  /** Extra context for this turn only, e.g. that the reply goes out as a comment's private reply. */
  notes?: string[];
  /**
   * Hybrid mode (stage 6): a turn that would send the contact something is kept as a draft for the team's approval
   * in Telegram (`ReplyDraftsService`) instead of being committed, and `sendDraft` commits it once approved. A turn
   * that sends them nothing (silence, a question to the team) is committed as usual, and a handoff sends them
   * nothing either: the team is notified and answers. Live and demo; a dry run commits nothing anyway.
   */
  hold?: boolean;
  /** A rework of a held draft: the agent gets that draft and what the team said about it. With `hold`. */
  revise?: { draftId: string };
}

/** What `ReplyDraftsService` keeps of a held turn, for `sendDraft` to commit: `finish()`'s outcome, as JSON. */
interface HeldOutcome {
  reply: string;
  agentResult: AgentTurnResult;
  focusMediaId: string | null;
  engagement: EngagementDecision | null;
  relaying: Array<{ id: string; number: number }>;
  /** The reminder the draft is (stage 7): marked sent when the draft goes out. Absent in drafts from before it. */
  followUpId?: string | null;
}

export interface OutgoingMessage {
  /** `service_details`: the agency's «що входить» text for one service, word for word. */
  kind: 'welcome' | 'reply' | 'payment_details' | 'service_details' | 'handoff_announce';
  text: string;
  imageUrls?: string[];
  /** The saved message row (not in dry_run), so a channel can record delivery on it. */
  messageId?: string;
}

export interface TurnHandoff {
  reason: string;
  summaryForManager: string | null;
}

export interface TurnRunResult {
  /**
   * `silent`: nothing was sent on purpose, traced: the agency's engagement rules decided so before the model, the
   * agent chose it (stay_silent), or the turn failed before the agency agent's first reply here (`failed_before_reply`).
   * `drafted`: the reply is held for the team's approval (`TurnRunInput.hold`); nothing was committed or sent.
   */
  status: 'replied' | 'handed_off' | 'skipped' | 'busy' | 'superseded' | 'silent' | 'drafted';
  /**
   * `profile_not_live`: the store's agent can't answer real contacts (no profile of this build today);
   * `profile_unavailable`: this build has no agent for the store's profile. Both only in live mode.
   */
  skipReason?:
    | 'paused'
    | 'human_in_control'
    | 'nothing_to_answer'
    | 'subscription_inactive'
    | 'no_permission'
    | 'profile_not_live'
    | 'profile_unavailable'
    /** The draft to rework or to send is no longer waiting for it (the team dropped it, the contact wrote again). */
    | 'draft_gone';
  /** Why a `silent` turn sent nothing. */
  silentReason?: string;
  /** The draft a `drafted` turn kept, with its card as the team gets it. */
  draft?: CreatedDraft;
  /** In send order. Already saved as outbound messages unless the mode is dry_run. */
  messages: OutgoingMessage[];
  handoff: TurnHandoff | null;
  /**
   * `leadBriefId`: the lead brief this turn handed to the team. `leadCard`: the team's card for it, returned instead
   * of sent outside live mode (demo, test chat, simulator).
   */
  committed: {
    orderId: string | null;
    paymentDetailsSent: boolean;
    leadBriefId?: string;
    leadCard?: string;
    /** «➕ Доповнення до заявки» for a brief already with the team, returned instead of sent outside live mode. */
    leadUpdate?: string;
    /**
     * The question this turn put to the team (stage 3c), with its Telegram message: sent in live mode, only recorded
     * in demo mode (test chat, simulator). A dry run records none; its trace shows the question.
     */
    teamQuestion?: { number: number; question: string; text: string };
    /** The team's answers (by question №) this turn passed on to the contact. */
    teamAnswersRelayed?: number[];
    /**
     * What this turn passed to the team about a current client (stage 3e), with its Telegram message: sent in live
     * mode, only recorded in demo mode (test chat, simulator). A dry run records none; its trace shows the note.
     */
    teamNotice?: { note: string; text: string };
  };
  agent: AgentTurnResult | null;
  traceId: string;
  /** The engagement rule that let the turn through or silenced it, and the screen's verdict (a profile with `engagement`). */
  engagement?: { rule: string; verdict?: string };
}

/** Why a turn that failed before the agency agent's first reply in the conversation sent nothing. */
export const FAILED_BEFORE_REPLY = 'failed_before_reply';
/**
 * Why a reminder turn (stage 7) sent nothing though it didn't choose silence: it failed or wanted a handoff. Nothing
 * goes to a contact who wrote nothing new, not even a handoff line.
 */
export const REMINDER_FAILED = 'reminder_failed';
/**
 * Failures that, for a profile with `engagement`, are silence until the agent has replied in the conversation: the
 * contact may not be a lead at all, so «передаю менеджеру» to them is worse than no reply.
 */
const SILENT_FAILURES: ReadonlySet<string> = new Set([
  'runner_error',
  'agent_error',
  'ungrounded_reply',
  'step_limit',
  'empty_reply',
  'lead_failed',
  'team_question_failed',
  'team_notice_failed',
  'rate_limited',
]);

/** Failures of a commit after the agent's reply was written: the reply likely says it happened, so it isn't sent. */
const COMMIT_FAILURES: ReadonlySet<string> = new Set(['lead_failed', 'team_question_failed', 'team_notice_failed']);

const LEASE_SECONDS = 120;
const WELCOME_AGAIN_AFTER_DAYS = 30;
const MAX_IMAGES = 4;
const DEFAULT_MAX_MESSAGES_PER_HOUR = 60;
const MATCHABLE: ReadonlySet<MessageAttachment['type']> = new Set([
  'customer_photo',
  'story_reply',
  'post_reply',
  'post_share',
  'post_comment',
]);

export const DEFAULT_HANDOFF_ANNOUNCE = 'Передаю розмову менеджеру — він відповість вам тут найближчим часом.';
const FIRST_REPLY_NOTE =
  "This is your first reply to this customer. A welcome line introducing you as the shop's AI assistant " +
  'is sent just before it, so do not greet or introduce yourself.';

interface ConversationRow {
  id: string;
  tenant_id: string;
  customer_id: string;
  status: ConversationStatus;
}

/**
 * One customer turn, end to end — the single pipeline the demo widget, the
 * simulator, the manual reply API and (Phase 4) Instagram all use:
 *
 *  1. lease the conversation, so two runs never answer the same thread;
 *  2. gates: paused store, the owner's permission for the Direct (a live reply
 *     needs `reply_to_customers`, a learning draft `read_messages`), manager in
 *     control, expired subscription, and (live)
 *     a customer sending more messages an hour than any person would, which
 *     caps what a script can spend;
 *  3. history (with conversation boundaries, and the images of stories and
 *     posts the customer pointed at) and media context;
 *  3b. for a profile with `engagement` (the agency), whom the agent answers
 *     at all (`EngagementService`): a silent decision ends the turn here,
 *     traced, before any model call;
 *  4. the agent;
 *  5. drop the reply if the customer wrote again meanwhile (Instagram only);
 *  6. commit staged effects for the mode, then compose and save the messages
 *     — welcome line first on a first reply, the store's announce line last
 *     on a handoff; none at all for a handoff the profile keeps silent (the
 *     agency's `complaint`);
 *  7. trace, release the lease.
 *
 * Any failure becomes an announced handoff, never a partial reply. For a
 * profile with `engagement`, a failure in a live or learning turn before the
 * agent's first reply in the conversation is silence instead, with a notice to us.
 */
@Injectable()
export class TurnRunner {
  private readonly logger = new Logger(TurnRunner.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly conversations: ConversationsService,
    private readonly traces: ConversationTracesService,
    private readonly history: HistoryBuilder,
    private readonly media: MediaContextResolver,
    private readonly agent: AgentService,
    private readonly storeSettings: AgentStoreSettingsService,
    private readonly subscriptions: SubscriptionsService,
    private readonly drafts: OrderDraftService,
    private readonly orders: OrdersService,
    private readonly telegram: TelegramService,
    private readonly config: ConfigService,
    private readonly contentMedia: ContentMediaService,
    private readonly contentLinks: ContentLinksService,
    private readonly contentQuestions: ContentQuestionsService,
    private readonly voice: VoiceMessagesService,
    private readonly leads: LeadBriefService,
    private readonly engagement: EngagementService,
    private readonly teamQuestions: TeamQuestionsService,
    private readonly replyDrafts: ReplyDraftsService,
    private readonly followUps: FollowUpsService,
  ) {}

  async run(input: TurnRunInput): Promise<TurnRunResult> {
    const traceId = randomUUID();
    const startedAt = new Date();
    const empty = { orderId: null, paymentDetailsSent: false };

    if (!(await this.acquireLease(input.conversationId))) {
      return { status: 'busy', messages: [], handoff: null, committed: empty, agent: null, traceId };
    }

    let settings: AgentStoreSettings | null = null;
    let conversation: ConversationRow | null = null;
    let history: AgentHistoryEntry[] = [];
    let firstReply = false;
    let newConversation = false;
    let engagement: EngagementDecision | null = null;
    // A reminder to a contact who stopped answering (stage 7): what the turn is for, and settled with how it ended.
    let reminding: PendingFollowUp | null = null;
    try {
      conversation = await this.loadConversation(input);
      settings = await this.storeSettings.load(input.tenantId);
      const live = input.mode !== 'dry_run';
      const runner = profileRunner(settings.profile);

      // A profile that can't answer real contacts, or one this build doesn't know, never sends live: no reply, no
      // handoff line, nothing anyone sees.
      if (input.mode === 'live' && !runner?.live) {
        this.logger.warn(`Live turn skipped for tenant ${input.tenantId}: profile «${settings.profile}» doesn't answer live`);
        return this.skipped(runner ? 'profile_not_live' : 'profile_unavailable', traceId);
      }
      if (live && settings.operatingMode === 'paused' && !input.ignorePause) return this.skipped('paused', traceId);
      // Hybrid mode sends nothing without the team's approval: a profile that can't hold a reply never answers live.
      if (input.mode === 'live' && settings.operatingMode === 'hybrid' && !runner?.approval) {
        this.logger.warn(`Live turn skipped for tenant ${input.tenantId}: hybrid mode, which profile «${settings.profile}» can't run`);
        return this.skipped('profile_not_live', traceId);
      }
      // The owner's permissions, checked here whoever calls: nothing is sent without `reply_to_customers`, and
      // learning mode doesn't read the Direct without `read_messages`. Demo mode (test chat, simulator) needs neither.
      if (input.mode === 'live' && !settings.directReply) return this.skipped('no_permission', traceId);
      if (input.mode === 'dry_run' && !settings.directRead) return this.skipped('no_permission', traceId);
      if (live && conversation.status === ConversationStatus.HumanInControl) {
        return this.skipped('human_in_control', traceId);
      }

      firstReply = !(await this.botWroteRecently(conversation.customer_id));
      // Unpaid: the bot goes quiet and messages wait for the managers, as
      // before DirectMate. No reply, no handoff line, nothing the customer sees.
      if (!(await this.subscriptions.isActive(input.tenantId))) return this.skipped('subscription_inactive', traceId);
      newConversation = input.mode === 'live' && !(await this.botRepliedIn(conversation.id));
      if (newConversation && !(await this.subscriptions.hasRoomForConversation(input.tenantId))) {
        return this.skipped('subscription_inactive', traceId);
      }
      if (input.mode === 'live') {
        const limit = this.maxMessagesPerHour();
        if ((await this.messagesLastHour(conversation.customer_id)) > limit) {
          return this.finish(input, conversation, settings, history, startedAt, traceId, {
            reply: null,
            handoff: {
              reason: 'rate_limited',
              summaryForManager: `Клієнт надіслав понад ${limit} повідомлень за годину; AI-агент зупинився.`,
            },
            firstReply,
          });
        }
      }

      // Images of the stories, posts and reels in the new messages (a video's frames take seconds), and the transcripts
      // of voice messages, for the history.
      await Promise.all([
        this.contentMedia.prepare(input.tenantId, conversation.id),
        this.voice.prepare(input.tenantId, conversation.id),
      ]);
      const built = await this.history.buildTurn({
        id: conversation.id,
        tenantId: conversation.tenant_id,
        customerId: conversation.customer_id,
      });
      history = built.history;
      // The team's answers the agent hasn't passed on yet (stage 3c): that turn runs even though the contact's message
      // isn't the last one (the agent's own «уточню в команди» is). A shop makes no query for it.
      const relaying = runner?.teamQuestions ? await this.teamQuestions.unrelayed(input.tenantId, conversation.id) : [];
      const lastSaid = [...history].reverse().find((e) => e.role !== 'note');
      // A reminder (stage 7) runs for the same reason: the agent's message is the last one, and nothing new came. One
      // the contact overtook is no longer needed; a dry run (the store went back to learning) sends none.
      const followUp =
        runner?.followUps && input.mode !== 'dry_run'
          ? await this.followUps.pending(input.tenantId, conversation.id, !!input.revise)
          : null;
      if (followUp && lastSaid?.role === 'customer') {
        await this.followUps.settle(followUp.id, { status: 'cancelled', reason: 'contact_wrote' });
      } else {
        reminding = followUp;
      }
      if (lastSaid?.role !== 'customer' && relaying.length === 0 && !reminding) return this.skipped('nothing_to_answer', traceId);

      // Whom the agent answers at all, decided in code before the model (the agency): silence is the default. Not
      // asked again for a rework: the team read the draft and wants a reply.
      if (runner?.engagement && !input.revise) {
        engagement = await this.engagement.decide({
          tenantId: input.tenantId,
          conversationId: conversation.id,
          customerId: conversation.customer_id,
          mode: input.mode,
          source: input.source,
          history,
          settings,
        });
        if (!engagement.answer) {
          return await this.afterFollowUp(
            reminding,
            await this.silentByRules(input, conversation, settings, history, startedAt, traceId, engagement, reminding),
          );
        }
      }

      // From the rows the history was built from, so a note never points at an image the history doesn't show.
      const fromMessages = mediaReferences(built.newAttachments);
      const given = input.mediaReference;
      // A reference the caller passed is the same one its saved message carries, which has the copy and caption.
      // When the new messages point at nothing, the shop's story or post from earlier in the conversation stays in
      // view: «так, давайте» is still about it, and the owner's link to it still counts.
      const earlier =
        given === undefined && fromMessages.length === 0 && built.focus
          ? mediaReferences([built.focus]).map((r) => ({ ...r, earlier: true }))
          : [];
      const references =
        given === undefined
          ? [...fromMessages, ...earlier]
          : given
            ? [fromMessages.find((r) => r.type === given.type && r.mediaId === given.mediaId) ?? given]
            : [];
      // Product matching is the shop's; another profile still sees the content's images and captions in the history.
      const mediaNotes =
        runner?.mediaMatching === false
          ? []
          : (await this.media.resolve(input.tenantId, conversation.id, references, trailingCustomerText(history))).notes;
      const notes = [
        ...mediaNotes,
        ...(firstReply && this.welcomeLine(settings) ? [runner?.firstReplyNote ?? FIRST_REPLY_NOTE] : []),
        // The engagement rules' word for the agent (a contact the team said to answer); a shop has no decision.
        ...(engagement?.note ? [engagement.note] : []),
        ...(input.notes ?? []),
      ];
      // Whether the agent may ask its team this turn (stage 3c): a live question needs a Telegram chat to go to; a demo
      // one is only recorded and a dry run's only traced, so they need none.
      const canAskTeam = runner?.teamQuestions
        ? input.mode !== 'live' || (await this.telegram.chatIdsFor(input.tenantId)).length > 0
        : undefined;
      // A rework (hybrid mode): the draft it replaces and everything the team said about this reply.
      const revision = input.revise ? await this.replyDrafts.revision(input.tenantId, input.revise.draftId) : null;
      if (input.revise && !revision) return this.skipped('draft_gone', traceId);
      // What the team said about earlier drafts in this conversation still holds (hybrid mode): read on every turn of a
      // profile whose replies the team approves, also after the store left hybrid mode.
      const earlierFeedback = runner?.approval
        ? await this.replyDrafts.earlierFeedback(input.tenantId, conversation.id, revision?.chain ?? [])
        : [];

      const agentResult = await this.agent.runTurn({
        tenantId: input.tenantId,
        conversationId: conversation.id,
        customerId: conversation.customer_id,
        history,
        notes,
        modelOverride: input.modelOverride,
        catalogPrompt: input.catalogPrompt,
        ...(canAskTeam !== undefined && { canAskTeam }),
        ...(revision && { teamFeedback: { draft: revision.reply, feedback: revision.feedback } }),
        ...(earlierFeedback.length > 0 && { earlierTeamFeedback: earlierFeedback }),
        ...(reminding && { followUp: { quietSince: reminding.quietSince } }),
      });

      if (input.supersede && (await this.hasNewerInbound(conversation.id, startedAt))) {
        await this.writeTrace(input, conversation, history, startedAt, traceId, agentResult, [], null, null, 'superseded', {
          engagement,
        });
        return {
          status: 'superseded',
          messages: [],
          handoff: null,
          committed: empty,
          agent: agentResult,
          traceId,
          ...engagementOf(engagement),
        };
      }

      // The agent chose to send nothing: no welcome line, no messages, no effects, no handoff. Traced with its reason.
      if (agentResult.silence) {
        await this.writeTrace(input, conversation, history, startedAt, traceId, agentResult, [], null, null, null, {
          engagement,
          followUp: reminding,
        });
        return await this.afterFollowUp(reminding, {
          status: 'silent',
          silentReason: agentResult.silence.reason,
          messages: [],
          handoff: null,
          committed: empty,
          agent: agentResult,
          traceId,
          ...engagementOf(engagement),
        });
      }

      // The agent asked its team and waits for the answer (stage 3f): `finish` commits the question (with a brief or a
      // message to the team from the same turn) and sends nothing, not even the welcome line. The reply comes with
      // the team's answer.
      const result = await this.finish(input, conversation, settings, history, startedAt, traceId, {
        reply: agentResult.reply,
        handoff: agentResult.handoff,
        firstReply,
        agentResult,
        focusMediaId: built.focusMediaId,
        engagement,
        relaying,
        followUp: reminding,
        ...(agentResult.waiting && { waiting: agentResult.waiting }),
      });
      // A conversation the bot took on counts toward the plan (and ends a trial at its limit).
      if (newConversation && result.messages.length > 0) {
        void this.subscriptions.recordConversation(input.tenantId).catch((e) =>
          this.logger.warn(`Counting the conversation failed: ${(e as Error).message}`),
        );
      }
      return await this.afterFollowUp(reminding, result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Turn failed for conversation ${input.conversationId}: ${message}`);
      if (!conversation) throw err;
      return this.afterFollowUp(
        reminding,
        await this.finish(input, conversation, settings, history, startedAt, traceId, {
          reply: null,
          handoff: { reason: 'runner_error', summaryForManager: null },
          firstReply,
          error: message,
          engagement,
          followUp: reminding,
        }),
      );
    } finally {
      await this.releaseLease(input.conversationId);
    }
  }

  /**
   * The engagement rules silenced the turn before the model: nothing is sent and nothing committed, no welcome line,
   * no handoff. Traced with the reason and the rule. A live turn the screen silenced may ask the team (never awaited).
   */
  private async silentByRules(
    input: TurnRunInput,
    conversation: ConversationRow,
    settings: AgentStoreSettings,
    history: AgentHistoryEntry[],
    startedAt: Date,
    traceId: string,
    decision: EngagementDecision,
    followUp: PendingFollowUp | null = null,
  ): Promise<TurnRunResult> {
    const silentReason = decision.silentReason ?? decision.rule;
    await this.writeTrace(input, conversation, history, startedAt, traceId, null, [], null, null, null, {
      silentReason,
      engagement: decision,
      followUp,
    });
    if (input.mode === 'live') {
      const turn = {
        tenantId: input.tenantId,
        conversationId: conversation.id,
        customerId: conversation.customer_id,
        mode: input.mode,
        history,
        settings,
      };
      void this.engagement
        .maybeAskTeam(turn, decision)
        .catch((err) => this.logger.warn(`Asking the team failed (non-fatal): ${(err as Error).message}`));
    }
    return {
      status: 'silent',
      silentReason,
      messages: [],
      handoff: null,
      committed: { orderId: null, paymentDetailsSent: false },
      agent: null,
      traceId,
      ...engagementOf(decision),
    };
  }

  /**
   * A failure that stays silent: the profile has `engagement`, the turn is real (live, or a learning draft) and the
   * agent hasn't replied in this conversation. Demo turns always hand off, so the simulator and the test chat never
   * hide a failure. A shop never gets past the first check that reads its profile.
   */
  private async failsSilently(
    input: TurnRunInput,
    conversation: ConversationRow,
    settings: AgentStoreSettings | null,
    handoff: TurnHandoff | null,
  ): Promise<boolean> {
    if (!handoff || !SILENT_FAILURES.has(handoff.reason)) return false;
    if (!profileRunner(settings?.profile)?.engagement) return false;
    if (input.mode !== 'live' && input.mode !== 'dry_run') return false;
    // Silence is the default: a store we can't read is treated as one the agent hasn't replied in.
    return !(await this.engagement.repliedIn(input.tenantId, conversation.id).catch(() => false));
  }

  /**
   * Nothing sent, nothing committed; the trace keeps the error and the handoff reason, and we get a notice. Not for
   * the rate limit: a contact who writes that much is nothing of ours to fix. A reminder turn (stage 7) that failed or
   * wanted a handoff ends the same way, as `reminder_failed`, without the notice: nothing new came from the contact.
   */
  private async silentFailure(
    input: TurnRunInput,
    conversation: ConversationRow,
    history: AgentHistoryEntry[],
    startedAt: Date,
    traceId: string,
    outcome: {
      agentResult?: AgentTurnResult;
      error?: string;
      engagement?: EngagementDecision | null;
      followUp?: PendingFollowUp | null;
    },
    handoff: TurnHandoff,
  ): Promise<TurnRunResult> {
    const silentReason = outcome.followUp ? REMINDER_FAILED : FAILED_BEFORE_REPLY;
    this.logger.warn(
      outcome.followUp
        ? `Reminder turn ${traceId} ended in ${handoff.reason}: nothing sent`
        : `Turn ${traceId} failed before the agent's first reply (${handoff.reason}): silent`,
    );
    await this.writeTrace(
      input,
      conversation,
      history,
      startedAt,
      traceId,
      outcome.agentResult ?? null,
      [],
      handoff,
      null,
      outcome.error ?? null,
      { silentReason, engagement: outcome.engagement, followUp: outcome.followUp },
    );
    if (handoff.reason !== 'rate_limited' && !outcome.followUp) {
      void this.engagement
        .noticeFailure({ tenantId: input.tenantId, conversationId: conversation.id, reason: handoff.reason })
        .catch((err) => this.logger.warn(`The failure notice failed: ${(err as Error).message}`));
    }
    return {
      status: 'silent',
      silentReason,
      messages: [],
      handoff: null,
      committed: { orderId: null, paymentDetailsSent: false },
      agent: outcome.agentResult ?? null,
      traceId,
      ...engagementOf(outcome.engagement),
    };
  }

  /**
   * A reminder turn's end, kept on its row (stage 7): sent, drafted for the team, silent (the agent saw nothing to
   * remind about), failed (nothing was sent) or cancelled (the turn didn't run). A busy or superseded turn leaves it:
   * the next turn, or the contact's message, decides.
   */
  private async afterFollowUp(followUp: PendingFollowUp | null, result: TurnRunResult): Promise<TurnRunResult> {
    if (!followUp) return result;
    const { traceId } = result;
    const settled =
      result.status === 'replied'
        ? { status: 'sent' as const, traceId }
        : result.status === 'drafted'
          ? { status: 'drafted' as const, traceId, draftId: result.draft?.id ?? null }
          : result.status === 'silent'
            ? { status: result.silentReason === REMINDER_FAILED ? ('failed' as const) : ('silent' as const), reason: result.silentReason ?? null, traceId }
            : result.status === 'handed_off'
              ? { status: 'failed' as const, reason: result.handoff?.reason ?? null, traceId }
              : result.status === 'skipped'
                ? { status: 'cancelled' as const, reason: result.skipReason ?? null }
                : null;
    if (settled) {
      await this.followUps
        .settle(followUp.id, settled)
        .catch((err) => this.logger.warn(`Recording reminder ${followUp.id} failed: ${(err as Error).message}`));
    }
    return result;
  }

  /** Commit effects, compose and save the messages, notify, trace. */
  private async finish(
    input: TurnRunInput,
    conversation: ConversationRow,
    settings: AgentStoreSettings | null,
    history: AgentHistoryEntry[],
    startedAt: Date,
    traceId: string,
    outcome: {
      reply: string | null;
      handoff: TurnHandoff | null;
      firstReply: boolean;
      agentResult?: AgentTurnResult;
      error?: string;
      /** The shop's content the customer pointed at last: what a `content_pick` is evidence for. */
      focusMediaId?: string | null;
      /** The engagement rule that let the turn through (a profile with `engagement`). */
      engagement?: EngagementDecision | null;
      /** The team's answers this turn passes on (a profile with `teamQuestions`): marked relayed once the reply is saved. */
      relaying?: Array<{ id: string; number: number }>;
      /** The turn asked the agency's team and sends nothing until it answers (stage 3f). */
      waiting?: AgentSilence;
      /** An approved draft being committed (`sendDraft`): its own trace holds the agent's steps and usage. */
      fromDraft?: { id: string; approvedBy: string | null; round: number; traceId: string | null };
      /** A reminder turn (stage 7): it sends the reminder or nothing at all. */
      followUp?: PendingFollowUp | null;
    },
  ): Promise<TurnRunResult> {
    let { reply, handoff } = outcome;
    // The store's mode as it is now, not as the turn loaded it: a pause or a switch to hybrid mode reaches a turn
    // already running.
    const modeNow = input.mode === 'live' ? await this.modeNow(input.tenantId) : null;
    // «/stop» in the store's Telegram chat while the turn was running: nothing is committed and nothing goes out.
    if (modeNow === 'paused' && !input.ignorePause) {
      this.logger.warn(`Turn ${traceId} dropped: the store was paused while it ran`);
      await this.writeTrace(
        input,
        conversation,
        history,
        startedAt,
        traceId,
        outcome.agentResult ?? null,
        [],
        null,
        null,
        outcome.error ? `${outcome.error} (paused)` : 'paused',
        { engagement: outcome.engagement },
      );
      return this.skipped('paused', traceId);
    }
    // A reminder turn that failed or wants a person sends nothing: the contact wrote nothing new to hand off for.
    if (handoff && outcome.followUp) {
      return this.silentFailure(input, conversation, history, startedAt, traceId, outcome, handoff);
    }
    // Before anything is committed: a failure before the agency agent's first reply here sends nothing at all.
    if (await this.failsSilently(input, conversation, settings, handoff)) {
      return this.silentFailure(input, conversation, history, startedAt, traceId, outcome, handoff!);
    }
    // Hybrid mode: a reply for the contact is kept for the team's approval, and nothing is committed until then.
    // The channel asks for it (`hold`); the runner also holds any live turn of a store in hybrid mode, whoever called
    // it (the manual reply API, a turn that began before the store switched), so nothing can go out unapproved.
    const held = !outcome.fromDraft && input.mode !== 'dry_run' && (!!input.hold || modeNow === 'hybrid');
    if (held && !handoff && reply && outcome.agentResult) {
      return this.holdDraft(input, conversation, settings, history, startedAt, traceId, { ...outcome, reply, agentResult: outcome.agentResult });
    }
    const runner = profileRunner(settings?.profile);
    const effects = handoff?.reason === 'runner_error' ? [] : outcome.agentResult?.effects ?? [];
    const committed: TurnRunResult['committed'] = { orderId: null, paymentDetailsSent: false };
    let paymentText: string | null = null;

    // Evidence for the content the customer pointed at: live only, never proof (the owner confirms).
    if (input.mode === 'live' && outcome.focusMediaId) {
      for (const effect of effects) {
        if (effect.type !== 'content_pick') continue;
        await this.contentLinks
          .addPick(input.tenantId, { mediaId: outcome.focusMediaId }, {
            productId: effect.productId,
            color: effect.color,
            conversationId: conversation.id,
          })
          .catch((err) => this.logger.warn(`Recording a content pick failed (non-fatal): ${(err as Error).message}`));
      }
    }

    // Place the order before anything is said about it.
    for (const effect of effects) {
      if (effect.type !== 'place_order' || input.mode === 'dry_run') continue;
      const placed = await this.drafts.placeOrder(input.tenantId, effect.checkoutSessionId, orderSource(input.source));
      if (!placed.ok) {
        // The reply likely says the order is placed; it isn't, so a person takes over.
        reply = null;
        handoff = { reason: 'order_failed', summaryForManager: `Не вдалося оформити замовлення: ${placed.error}` };
        break;
      }
      committed.orderId = placed.orderId;
      if (input.mode === 'live' && !placed.alreadyPlaced) {
        void this.announceOrder(input.tenantId, placed.orderId);
        // The order is evidence on this conversation's picks; a suggestion's first order asks the owner.
        void this.contentQuestions.afterOrder(input.tenantId, conversation.id, {
          orderId: placed.orderId,
          checkoutSessionId: effect.checkoutSessionId,
        });
      }
    }

    for (const effect of effects) {
      if (effect.type !== 'send_payment_details' || handoff?.reason === 'order_failed') continue;
      if (input.mode === 'dry_run') {
        paymentText = effect.text;
      } else if (await this.drafts.claimPaymentDetailsSend(input.tenantId, effect.checkoutSessionId)) {
        paymentText = effect.text;
        committed.paymentDetailsSent = true;
      }
    }

    // A lead goes to the team before anything says it went. Live sends the team's card; elsewhere it is returned.
    for (const effect of effects) {
      if (effect.type !== 'submit_lead' || input.mode === 'dry_run') continue;
      try {
        const submitted = await this.leads.submit(input.tenantId, effect.briefId);
        committed.leadBriefId = effect.briefId;
        const card = submitted ? await this.leadCard(input.tenantId, effect.briefId, settings) : null;
        if (card && input.mode === 'live') {
          if (await this.leads.claimNotify(input.tenantId, effect.briefId)) {
            // The team corrects engagement from the card: «Не лід — не відповідати» mutes the contact.
            const buttons = runner?.engagement ? [notALeadButton(conversation.customer_id)] : undefined;
            // Its messages are kept, so what the lead adds later is edited into this card (`commitLeadUpdates`).
            const briefId = effect.briefId;
            void this.telegram
              .notifyLead(card, buttons)
              .then((sent) => this.leads.saveCardMessages(input.tenantId, briefId, sent))
              .catch((err) => this.logger.error(`Telegram lead card failed: ${err}`));
          }
        } else if (card) {
          committed.leadCard = this.telegram.leadCardMessage(card);
        }
      } catch (err) {
        this.logger.error(`Submitting lead brief ${effect.briefId} failed: ${(err as Error).message}`);
        // The reply likely says the team has it; it doesn't, so a person takes over.
        reply = null;
        handoff = { reason: 'lead_failed', summaryForManager: 'Не вдалося передати заявку команді: перегляньте розмову.' };
        break;
      }
    }
    // A question for the team goes on record before the reply that says the agent is checking (stage 3c). Live sends
    // it to the store's Telegram chats; demo records it and returns its message; a dry run only traces it.
    let teamAsked: { number: number | null; about: string; question: string } | null = null;
    for (const effect of effects) {
      // Only a profile that asks its team commits a question. A handoff in the same turn wins: a person takes the
      // conversation, and the question would reach the team twice.
      if (effect.type !== 'ask_team' || handoff || !runner?.teamQuestions) continue;
      if (input.mode === 'dry_run') {
        teamAsked = { number: null, about: effect.about, question: effect.question };
        continue;
      }
      try {
        const asked = await this.teamQuestions.ask({
          tenantId: input.tenantId,
          conversationId: conversation.id,
          customerId: conversation.customer_id,
          about: effect.about,
          question: effect.question,
          contactWords: trailingCustomerText(history),
          mode: input.mode,
        });
        // Not recorded: a question was already open, or a daily limit was reached since the tool checked.
        if (!asked) throw new Error('the question was not recorded');
        committed.teamQuestion = { number: asked.number, question: asked.question, text: asked.text };
        teamAsked = { number: asked.number, about: effect.about, question: asked.question };
      } catch (err) {
        this.logger.error(`Asking the team for conversation ${conversation.id} failed: ${(err as Error).message}`);
        // The reply likely says the agent is checking with the team; nobody was asked, so a person takes over.
        reply = null;
        handoff = { reason: 'team_question_failed', summaryForManager: 'Не вдалося передати питання команді: перегляньте розмову.' };
      }
      break;
    }
    // What a current client sent for the team to act on goes on record before the reply that says the team has it
    // (stage 3e). Live sends it to the store's Telegram chats; demo records it and returns its message; a dry run only
    // traces it. A handoff in the same turn wins, as for a question: a person takes the conversation.
    let teamTold: { note: string; recorded: boolean } | null = null;
    for (const effect of effects) {
      if (effect.type !== 'tell_team' || handoff || !runner?.teamQuestions) continue;
      if (input.mode === 'dry_run') {
        teamTold = { note: effect.note, recorded: false };
        break;
      }
      try {
        const told = await this.teamQuestions.tell({
          tenantId: input.tenantId,
          conversationId: conversation.id,
          customerId: conversation.customer_id,
          note: effect.note,
          contactWords: trailingCustomerText(history),
          mode: input.mode,
        });
        // Not recorded: a daily limit was reached since the tool checked.
        if (!told) throw new Error('the notice was not recorded');
        committed.teamNotice = { note: told.note, text: told.text };
        teamTold = { note: told.note, recorded: true };
      } catch (err) {
        this.logger.error(`Telling the team for conversation ${conversation.id} failed: ${(err as Error).message}`);
        // The reply likely says the team has it; nobody was told, so a person takes over.
        reply = null;
        handoff = {
          reason: 'team_notice_failed',
          summaryForManager: 'Не вдалося передати команді повідомлення клієнта: перегляньте розмову.',
        };
      }
      break;
    }
    // Nothing else was committed for the agency before its lead, its question or its message to the team: a failed
    // commit before its first reply is silence too, and so is any failed commit of a reminder turn.
    if (handoff && outcome.followUp) {
      return this.silentFailure(input, conversation, history, startedAt, traceId, outcome, handoff);
    }
    if (handoff && COMMIT_FAILURES.has(handoff.reason) && (await this.failsSilently(input, conversation, settings, handoff))) {
      return this.silentFailure(input, conversation, history, startedAt, traceId, outcome, handoff);
    }
    // What a lead added to a brief already with the team: one addition per brief per turn. Live sends it; demo returns it.
    if (input.mode !== 'dry_run') await this.commitLeadUpdates(input, conversation, settings, effects, committed);
    // A handoff the profile keeps silent (the agency's `complaint`, stage 3e): nothing goes to the contact, not the
    // agent's text, the welcome line, «що входить» or the announce line; a person answers. It is escalated, notified
    // and traced like any other handoff.
    // In hybrid mode every handoff is silent: nothing reaches the contact without the team's approval, and the team,
    // notified, answers.
    const silentHandoff =
      !!handoff && (held || !!outcome.fromDraft || !!runner?.silentHandoffs?.some((reason) => reason === handoff?.reason));
    if (silentHandoff) {
      reply = null;
      paymentText = null;
    }
    // The agency's «що входить» texts, word for word, each as its own message after the reply.
    const serviceTexts = reply
      ? effects.filter((e): e is Extract<StagedEffect, { type: 'send_text' }> => e.type === 'send_text')
      : [];

    const images = effects
      .flatMap((e) =>
        e.type === 'show_products' ? e.images.map((i) => i.url) : e.type === 'send_size_chart' ? [e.imageUrl] : [],
      )
      .slice(0, MAX_IMAGES);

    // Waiting for the team (stage 3f), unless a commit failed and a person took over: nothing goes to the contact.
    const waiting = !handoff && !reply ? (outcome.waiting ?? null) : null;
    const messages: OutgoingMessage[] = [];
    const welcome = outcome.firstReply && !silentHandoff && !waiting ? this.welcomeLine(settings) : null;
    if (welcome) messages.push({ kind: 'welcome', text: welcome });
    if (reply) messages.push({ kind: 'reply', text: reply, ...(images.length > 0 && { imageUrls: images }) });
    if (paymentText) messages.push({ kind: 'payment_details', text: paymentText });
    for (const effect of serviceTexts) {
      messages.push({ kind: 'service_details', text: effect.text });
      if (input.mode !== 'dry_run') {
        await this.leads.recordDetailsSent(
          { tenantId: input.tenantId, conversationId: conversation.id, customerId: conversation.customer_id },
          effect.key,
        );
      }
    }
    if (handoff && !silentHandoff) {
      messages.push({ kind: 'handoff_announce', text: settings?.handoffAnnounce ?? DEFAULT_HANDOFF_ANNOUNCE });
    }

    if (input.mode !== 'dry_run') {
      // The products the reply was about, so later turns can refer back to them (HistoryBuilder).
      const products = reply && outcome.agentResult ? productsInReply(outcome.agentResult.steps, reply) : [];
      for (const m of messages) {
        const saved = await this.conversations.saveMessage(
          conversation.id,
          input.tenantId,
          MessageDirection.Outbound,
          MessageRole.Assistant,
          m.text,
          undefined,
          {
            kind: m.kind,
            ...(m.imageUrls && { imageUrls: m.imageUrls }),
            ...(m.kind === 'reply' && products.length > 0 && { products }),
          },
          undefined,
          // The channel sends it next and marks it sent or failed. The manual reply API only returns it.
          input.mode === 'live' && input.source === 'instagram' ? 'sending' : null,
        );
        if (saved?.id) m.messageId = saved.id;
      }
    }
    // The team's answers went out with this reply (stage 3c): the agent doesn't pass them on again.
    if (input.mode !== 'dry_run' && reply && outcome.relaying?.length) {
      await this.teamQuestions.markRelayed(
        input.tenantId,
        outcome.relaying.map((q) => q.id),
      );
      committed.teamAnswersRelayed = outcome.relaying.map((q) => q.number);
    }
    if (handoff && input.mode === 'live') await this.escalate(input, conversation, handoff, history);
    // A lead whose brief went to the team wrote again: the team hears it once per conversation.
    if (input.mode === 'live' && runner?.leads) {
      void this.leadFollowUp(input, conversation, history, startedAt, settings).catch((err) =>
        this.logger.error(`Lead follow-up notice failed: ${err}`),
      );
    }

    await this.writeTrace(
      input,
      conversation,
      history,
      startedAt,
      traceId,
      // An approved draft's own trace holds the agent's steps and usage: counted once.
      outcome.fromDraft ? null : (outcome.agentResult ?? null),
      messages,
      handoff,
      committed.orderId,
      outcome.error ?? null,
      {
        ...(waiting && { silentReason: waiting.reason }),
        ...(outcome.fromDraft && {
          approval: {
            draftId: outcome.fromDraft.id,
            by: outcome.fromDraft.approvedBy,
            round: outcome.fromDraft.round,
            draftTraceId: outcome.fromDraft.traceId,
          },
        }),
        engagement: outcome.engagement,
        followUp: outcome.followUp,
        ...((teamAsked || committed.teamAnswersRelayed || teamTold) && {
          teamQuestions: {
            ...(teamAsked && { asked: teamAsked }),
            ...(committed.teamAnswersRelayed && { relayed: committed.teamAnswersRelayed }),
            ...(teamTold && { told: teamTold }),
          },
        }),
      },
    );

    return {
      status: handoff ? 'handed_off' : waiting ? 'silent' : 'replied',
      ...(waiting && { silentReason: waiting.reason }),
      messages,
      handoff,
      committed,
      agent: outcome.agentResult ?? null,
      traceId,
      ...engagementOf(outcome.engagement),
    };
  }

  /**
   * «➕ Доповнення до заявки»: what `update_brief` added this turn to a brief already with the team, one addition per
   * brief. Live sends it to the team; demo returns it in `committed.leadUpdate`.
   */
  private async commitLeadUpdates(
    input: TurnRunInput,
    conversation: ConversationRow,
    settings: AgentStoreSettings | null,
    effects: StagedEffect[],
    committed: TurnRunResult['committed'],
  ): Promise<void> {
    const byBrief = new Map<string, LeadChanges[]>();
    for (const effect of effects) {
      if (effect.type === 'lead_update') byBrief.set(effect.briefId, [...(byBrief.get(effect.briefId) ?? []), effect.changes]);
    }
    for (const [briefId, changes] of byBrief) {
      // The brief's kind: a job seeker's city is «Місто», not a store question with the same key.
      const kind = (await this.leads.byId(input.tenantId, briefId).catch(() => null))?.kind;
      const params = leadUpdateParams(changes, this.agencyConfig(settings), {
        tenantId: input.tenantId,
        conversationId: conversation.id,
        customerName: await this.contactName(conversation.id),
        kind,
      });
      if (input.mode === 'live') {
        void this.sendLeadUpdate(input.tenantId, conversation, briefId, params, settings).catch((err) =>
          this.logger.error(`Lead update for ${briefId} failed: ${err}`),
        );
      } else {
        // What the team would see: the line under the card, and the card as it now reads.
        const card = await this.leadCard(input.tenantId, briefId, settings).catch(() => null);
        committed.leadUpdate = card
          ? [
              this.telegram.leadAddedLine(params),
              '',
              this.telegram.leadCardMessage(card, { updatedAt: this.clockNow(settings) }),
            ].join('\n')
          : this.telegram.leadUpdateMessage(params);
      }
    }
  }

  /**
   * Hybrid mode: the reply is handed to `ReplyDraftsService`, which shows it to the team, and nothing is committed:
   * no message saved, no lead or note to the team sent. The trace is the turn's own (decision `draft`, the reply as
   * drafted). A rework whose draft the team dropped meanwhile keeps nothing.
   *
   * One thing does go at once: what the contact added to a brief already with the team (`lead_update`). `update_brief`
   * saved it when the tool ran, so the turn that reworks or replaces this draft sees no change and stages none: kept
   * only in the draft, the addition would be lost with it. It is information for the team, not words for the contact.
   */
  private async holdDraft(
    input: TurnRunInput,
    conversation: ConversationRow,
    settings: AgentStoreSettings | null,
    history: AgentHistoryEntry[],
    startedAt: Date,
    traceId: string,
    outcome: {
      reply: string;
      agentResult: AgentTurnResult;
      firstReply: boolean;
      focusMediaId?: string | null;
      engagement?: EngagementDecision | null;
      relaying?: Array<{ id: string; number: number }>;
      followUp?: PendingFollowUp | null;
    },
  ): Promise<TurnRunResult> {
    const { reply } = outcome;
    const committed: TurnRunResult['committed'] = { orderId: null, paymentDetailsSent: false };
    await this.commitLeadUpdates(input, conversation, settings, outcome.agentResult.effects, committed);
    const leadUpdated = outcome.agentResult.effects.some((e) => e.type === 'lead_update');
    // Stored without the additions just sent, so the approved draft doesn't send them again.
    const agentResult: AgentTurnResult = {
      ...outcome.agentResult,
      effects: outcome.agentResult.effects.filter((e) => e.type !== 'lead_update'),
    };
    const effects = agentResult.effects;
    const welcome = outcome.firstReply ? this.welcomeLine(settings) : null;
    const serviceTexts = effects.flatMap((e) => (e.type === 'send_text' ? [e.text] : []));
    const teamNote = effects.find((e): e is Extract<StagedEffect, { type: 'tell_team' }> => e.type === 'tell_team')?.note ?? null;
    const stored: HeldOutcome = {
      reply,
      agentResult,
      focusMediaId: outcome.focusMediaId ?? null,
      engagement: outcome.engagement ?? null,
      relaying: outcome.relaying ?? [],
      followUpId: outcome.followUp?.id ?? null,
    };
    // The store's reply delay: an approved reply doesn't go before it (`engagement.replyDelayMinutes`).
    const range = profileRunner(settings?.profile)?.engagement ? replyDelayRangeOf(settings?.agencyConfig) : null;
    const draft = await this.replyDrafts.create({
      tenantId: input.tenantId,
      conversationId: conversation.id,
      customerId: conversation.customer_id,
      mode: input.mode === 'demo' ? 'demo' : 'live',
      traceId,
      turnStartedAt: startedAt,
      contactWords: trailingCustomerText(history),
      reply,
      extras: extraLines({
        welcomeLine: !!welcome,
        serviceTexts,
        lead: effects.some((e) => e.type === 'submit_lead'),
        leadUpdate: leadUpdated,
        teamNote,
        answers: stored.relaying.map((q) => q.number),
      }),
      outcome: stored as unknown as Record<string, unknown>,
      replacesId: input.revise?.draftId ?? null,
      // A demo draft (the simulator) is approved and sent at once: no delay to wait out. A reminder (stage 7) answers
      // no message of the contact's, so it has no delay either: approved, it goes at once.
      delaySeconds: range && input.mode !== 'demo' && !outcome.followUp ? drawReplyDelaySeconds(range) : null,
      quietSince: outcome.followUp?.quietSince ?? null,
    });
    const preview: OutgoingMessage[] = [
      ...(welcome ? [{ kind: 'welcome' as const, text: welcome }] : []),
      { kind: 'reply' as const, text: reply },
      ...serviceTexts.map((text) => ({ kind: 'service_details' as const, text })),
    ];
    // The trace keeps the agent's own result (the addition to the brief with it). A rework whose draft is gone shows
    // no reply: none was kept.
    await this.writeTrace(input, conversation, history, startedAt, traceId, outcome.agentResult, draft ? preview : [], null, null, draft ? null : 'draft_gone', {
      engagement: outcome.engagement,
      followUp: outcome.followUp,
      ...(draft && { draft: { id: draft.id, round: draft.round } }),
    });
    if (!draft) return { ...this.skipped('draft_gone', traceId), committed };
    return {
      status: 'drafted',
      messages: [],
      handoff: null,
      committed,
      agent: agentResult,
      traceId,
      draft,
      ...engagementOf(outcome.engagement),
    };
  }

  /**
   * Commit an approved draft (hybrid mode): what `finish()` would have done for the turn that drafted it, now. The
   * draft is claimed first (only one caller gets it, only once its time has come, never after the contact wrote
   * again), under the conversation's lease and a live turn's gates. Live: the caller sends `messages` and reports to
   * `ReplyDraftsService.delivered`; a draft that ends any other way is reported here. Demo (the simulator): nothing
   * leaves the system, and the draft is marked sent.
   */
  async sendDraft(input: { tenantId: string; conversationId: string; draftId: string; source: TraceSource }): Promise<TurnRunResult> {
    const traceId = randomUUID();
    const startedAt = new Date();
    if (!(await this.acquireLease(input.conversationId))) {
      return { status: 'busy', messages: [], handoff: null, committed: { orderId: null, paymentDetailsSent: false }, agent: null, traceId };
    }
    let claimed: ClaimedDraft | null = null;
    let conversation: ConversationRow | null = null;
    let settings: AgentStoreSettings | null = null;
    let turn: TurnRunInput | null = null;
    try {
      conversation = await this.loadConversation(input);
      settings = await this.storeSettings.load(input.tenantId);
      claimed = await this.replyDrafts.claimForSend(input.tenantId, input.draftId);
      if (!claimed) return this.skipped('draft_gone', traceId);
      turn = { tenantId: input.tenantId, conversationId: input.conversationId, mode: claimed.mode, source: input.source };
      if (claimed.mode === 'live') {
        const refused =
          this.refusesToSend(settings, conversation) ??
          ((await this.subscriptions.isActive(input.tenantId)) ? null : ({ how: 'mode', skip: 'subscription_inactive' } as const));
        if (refused) {
          await this.replyDrafts.delivered(input.tenantId, claimed.id, refused.how);
          return this.skipped(refused.skip, traceId);
        }
      }
      const stored = claimed.outcome as unknown as HeldOutcome;
      const firstReply = !(await this.botWroteRecently(conversation.customer_id));
      const newConversation = claimed.mode === 'live' && !(await this.botRepliedIn(conversation.id));
      const built = await this.history.buildTurn({
        id: conversation.id,
        tenantId: conversation.tenant_id,
        customerId: conversation.customer_id,
      });
      const result = await this.finish(turn, conversation, settings, built.history, startedAt, traceId, {
        reply: stored.reply,
        handoff: null,
        firstReply,
        agentResult: stored.agentResult,
        focusMediaId: stored.focusMediaId,
        engagement: stored.engagement,
        relaying: stored.relaying,
        fromDraft: { id: claimed.id, approvedBy: claimed.approvedBy, round: claimed.round, traceId: claimed.traceId },
      });
      if (newConversation && result.messages.length > 0) {
        void this.subscriptions.recordConversation(input.tenantId).catch((e) =>
          this.logger.warn(`Counting the conversation failed: ${(e as Error).message}`),
        );
      }
      // The reminder the draft was (stage 7) reached the contact.
      if (stored.followUpId && result.status === 'replied') {
        await this.followUps
          .settle(stored.followUpId, { status: 'sent', traceId })
          .catch((err) => this.logger.warn(`Recording reminder ${stored.followUpId} failed: ${(err as Error).message}`));
      }
      // Not a reply after all: the store was paused meanwhile, or committing it failed and a person took over.
      if (result.status === 'skipped') await this.replyDrafts.delivered(input.tenantId, claimed.id, 'paused');
      else if (result.status !== 'replied') await this.replyDrafts.delivered(input.tenantId, claimed.id, 'failed');
      else if (claimed.mode === 'demo') await this.replyDrafts.delivered(input.tenantId, claimed.id, 'sent');
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Sending draft ${input.draftId} failed for conversation ${input.conversationId}: ${message}`);
      if (!conversation || !claimed || !turn) throw err;
      await this.replyDrafts.delivered(input.tenantId, claimed.id, 'failed').catch(() => undefined);
      return this.finish(turn, conversation, settings, [], startedAt, traceId, {
        reply: null,
        handoff: { reason: 'runner_error', summaryForManager: null },
        firstReply: false,
        error: message,
        fromDraft: { id: claimed.id, approvedBy: claimed.approvedBy, round: claimed.round, traceId: claimed.traceId },
      });
    } finally {
      await this.releaseLease(input.conversationId);
    }
  }

  /** A live turn's gates, for a draft about to be sent: why it may not go, in the drafts' words and the runner's. */
  private refusesToSend(
    settings: AgentStoreSettings,
    conversation: ConversationRow,
  ): { how: 'paused' | 'manager' | 'mode'; skip: NonNullable<TurnRunResult['skipReason']> } | null {
    const runner = profileRunner(settings.profile);
    if (!runner?.live) return { how: 'mode', skip: runner ? 'profile_not_live' : 'profile_unavailable' };
    if (settings.operatingMode === 'paused') return { how: 'paused', skip: 'paused' };
    if (!settings.directReply) return { how: 'mode', skip: 'no_permission' };
    if (conversation.status === ConversationStatus.HumanInControl) return { how: 'manager', skip: 'human_in_control' };
    // The conversation ended (the contact came back after the idle cut-off and writes in a new one).
    if (conversation.status === ConversationStatus.Closed) return { how: 'mode', skip: 'draft_gone' };
    return null;
  }

  /** The store's mode as it is now, not as the turn loaded it: «/stop» takes effect on a turn already running. */
  private async modeNow(tenantId: string): Promise<string | null> {
    const [row]: Array<{ operating_mode: string }> = await this.dataSource.query(
      `SELECT operating_mode FROM store_configs WHERE tenant_id = $1`,
      [tenantId],
    );
    return row?.operating_mode ?? null;
  }

  private skipped(skipReason: TurnRunResult['skipReason'], traceId: string): TurnRunResult {
    return {
      status: 'skipped',
      skipReason,
      messages: [],
      handoff: null,
      committed: { orderId: null, paymentDetailsSent: false },
      agent: null,
      traceId,
    };
  }

  private async loadConversation(input: { tenantId: string; conversationId: string }): Promise<ConversationRow> {
    const [row]: ConversationRow[] = await this.dataSource.query(
      `SELECT id, tenant_id, customer_id, status FROM conversations WHERE id = $1 AND tenant_id = $2`,
      [input.conversationId, input.tenantId],
    );
    if (!row) throw new Error(`Conversation ${input.conversationId} not found for tenant ${input.tenantId}`);
    return row;
  }

  /**
   * One atomic UPDATE claims the conversation until the lease runs out — no
   * pooled connection is held across the model calls, and a run that dies
   * leaves a lease that simply expires.
   */
  private async acquireLease(conversationId: string): Promise<boolean> {
    const rows = returnedRows<{ id: string }>(
      await this.dataSource.query(
        `UPDATE conversations SET processing_until = now() + make_interval(secs => $2)
          WHERE id = $1 AND (processing_until IS NULL OR processing_until < now())
          RETURNING id`,
        [conversationId, LEASE_SECONDS],
      ),
    );
    return rows.length > 0;
  }

  private async releaseLease(conversationId: string): Promise<void> {
    await this.dataSource
      .query(`UPDATE conversations SET processing_until = NULL WHERE id = $1`, [conversationId])
      .catch((err) => this.logger.error(`Failed to release lease on ${conversationId}: ${err}`));
  }

  /** Whether the bot has answered in this conversation before (a new one counts toward the plan). */
  private async botRepliedIn(conversationId: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT 1 FROM messages WHERE conversation_id = $1 AND role = $2 LIMIT 1`,
      [conversationId, MessageRole.Assistant],
    );
    return rows.length > 0;
  }

  /**
   * The store's welcome line, the agent's introduction as an AI assistant. None when the store has none, or when its
   * profile lets it stop announcing the agent as an AI and it has (an agency's `style.announceAi: false`, stage 3d).
   */
  private welcomeLine(settings: AgentStoreSettings | null): string | null {
    if (!settings?.welcomeLine) return null;
    const hidden = profileRunner(settings.profile)?.announceSwitch && !announcesAi(settings.agencyConfig);
    return hidden ? null : settings.welcomeLine;
  }

  /**
   * The welcome line introduces the bot to someone meeting it. It's one
   * Instagram thread per customer, so a new conversation after a day's gap
   * isn't a new acquaintance: welcome only when the bot hasn't written to this
   * customer, in any conversation, for WELCOME_AGAIN_AFTER_DAYS.
   */
  private async botWroteRecently(customerId: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.customer_id = $1 AND m.role = $2
          AND m.created_at > now() - make_interval(days => $3)
        LIMIT 1`,
      [customerId, MessageRole.Assistant, WELCOME_AGAIN_AFTER_DAYS],
    );
    return rows.length > 0;
  }

  /** What the customer's messages since the last reply point at: photos, and stories and posts with our copy and caption. */
  /** Inbound messages from this customer in the last hour, across conversations. */
  private async messagesLastHour(customerId: string): Promise<number> {
    const [row]: Array<{ n: number }> = await this.dataSource.query(
      `SELECT count(*)::int AS n FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.customer_id = $1 AND m.direction = $2 AND m.created_at > now() - interval '1 hour'`,
      [customerId, MessageDirection.Inbound],
    );
    return row?.n ?? 0;
  }

  private maxMessagesPerHour(): number {
    return this.config.get<number>('agent.maxCustomerMessagesPerHour') || DEFAULT_MAX_MESSAGES_PER_HOUR;
  }

  private async hasNewerInbound(conversationId: string, since: Date): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT 1 FROM messages WHERE conversation_id = $1 AND direction = $2 AND created_at > $3 LIMIT 1`,
      [conversationId, MessageDirection.Inbound, since],
    );
    return rows.length > 0;
  }

  private async escalate(
    input: TurnRunInput,
    conversation: ConversationRow,
    handoff: TurnHandoff,
    history: AgentHistoryEntry[],
  ): Promise<void> {
    await this.conversations.escalate(conversation.id, handoff.reason);
    const [customer]: Array<{ full_name: string | null; username: string | null }> = await this.dataSource.query(
      `SELECT full_name, username FROM customers WHERE id = $1`,
      [conversation.customer_id],
    );
    void this.telegram
      .notifyHandoff({
        tenantId: input.tenantId,
        customerName:
          [customer?.full_name, customer?.username && `@${customer.username}`].filter(Boolean).join(' ') || 'Клієнт',
        reason: handoff.reason,
        conversationId: conversation.id,
        lastMessage: trailingCustomerText(history),
        summary: handoff.summaryForManager ?? undefined,
      })
      .catch((err) => this.logger.error(`Telegram handoff notification failed: ${err}`));
  }

  /** The store's agency config, or null when it can't be read (labels then fall back to keys). */
  private agencyConfig(settings: AgentStoreSettings | null) {
    const parsed = parseAgencyConfig(settings?.agencyConfig);
    return parsed.ok ? parsed.config : null;
  }

  /** «Олена @olena.cafe»: the conversation's contact as the team knows them. */
  private async contactName(conversationId: string): Promise<string> {
    const [row]: Array<{ full_name: string | null; username: string | null }> = await this.dataSource.query(
      `SELECT cu.full_name, cu.username FROM customers cu JOIN conversations c ON c.customer_id = cu.id WHERE c.id = $1`,
      [conversationId],
    );
    return [row?.full_name, row?.username && `@${row.username}`].filter(Boolean).join(' ') || 'Контакт';
  }

  /**
   * An addition to a brief already with the team: edited into its card (the whole brief again, «✏️ Оновлено о …» at
   * the top, the same «Не лід» button) with a one-line reply under it. A card sent before its messages were kept, or one
   * that reached no chat, gets «➕ Доповнення до заявки» on its own instead.
   */
  private async sendLeadUpdate(
    tenantId: string,
    conversation: ConversationRow,
    briefId: string,
    update: LeadUpdateParams,
    settings: AgentStoreSettings | null,
  ): Promise<void> {
    const messages = await this.leads.cardMessages(tenantId, briefId);
    const card = messages.length > 0 ? await this.leadCard(tenantId, briefId, settings) : null;
    if (card) {
      const buttons = profileRunner(settings?.profile)?.engagement ? [notALeadButton(conversation.customer_id)] : undefined;
      const text = this.telegram.leadCardMessage(card, { updatedAt: this.clockNow(settings) });
      if (await this.telegram.updateLeadCard(messages, text, buttons, update)) return;
    }
    await this.telegram.notifyLeadUpdate(update);
  }

  /** «14:32» in the store's time zone, for the team's cards. */
  private clockNow(settings: AgentStoreSettings | null): string {
    return clockTime(new Date(), settings?.timezone || 'Europe/Kyiv');
  }

  /** The team's card for a lead brief: service titles and question labels from the store's agency config. */
  private async leadCard(
    tenantId: string,
    briefId: string,
    settings: AgentStoreSettings | null,
  ): Promise<LeadCardParams | null> {
    const brief = await this.leads.byId(tenantId, briefId);
    if (!brief) return null;
    const parsed = parseAgencyConfig(settings?.agencyConfig);
    return leadCardParams(brief, parsed.ok ? parsed.config : null, {
      tenantId,
      customerName: await this.contactName(brief.conversationId),
    });
  }

  /** «Лід написав знову», once per conversation, for a contact whose brief went to the team before this turn. */
  private async leadFollowUp(
    input: TurnRunInput,
    conversation: ConversationRow,
    history: AgentHistoryEntry[],
    startedAt: Date,
    settings: AgentStoreSettings | null,
  ): Promise<void> {
    const brief = await this.leads.claimFollowUp(
      { tenantId: input.tenantId, conversationId: conversation.id, customerId: conversation.customer_id },
      startedAt,
    );
    if (!brief) return;
    const parsed = parseAgencyConfig(settings?.agencyConfig);
    const card = await this.leads.cardMessages(input.tenantId, brief.id).catch(() => []);
    await this.telegram.notifyLeadWroteAgain(
      {
        tenantId: input.tenantId,
        conversationId: conversation.id,
        customerName: await this.contactName(conversation.id),
        lastMessage: trailingCustomerText(history),
        submittedAt: brief.submittedAt,
        services: brief.services.map((key) => (parsed.ok ? findService(parsed.config, key)?.title : undefined) ?? key),
      },
      card,
    );
  }

  /** n8n order sync and the manager's new-order message. Never fails the turn. */
  private async announceOrder(tenantId: string, orderId: string): Promise<void> {
    try {
      const order = await this.dataSource.getRepository(Order).findOneByOrFail({ id: orderId, tenantId });
      await this.orders.triggerExternalSync(order);
      const [items, delivery, customer]: [
        Array<{ title: string; color: string | null; size: string | null; qty: number; unit_price: string | null }>,
        Array<{
          full_name: string | null;
          phone: string | null;
          city: string | null;
          branch: string | null;
          payment_method: string | null;
          comment: string | null;
        }>,
        Array<{ full_name: string | null; username: string | null }>,
      ] = await Promise.all([
        this.dataSource.query(
          `SELECT p.title, v.color, v.size, oi.qty, oi.unit_price
             FROM order_items oi
             JOIN products p ON p.id = oi.product_id
             LEFT JOIN product_variants v ON v.id = oi.variant_id
            WHERE oi.order_id = $1
            ORDER BY oi.created_at`,
          [orderId],
        ),
        order.checkoutSessionId
          ? this.dataSource.query(
              `SELECT full_name, phone, city, branch, payment_method, comment
                 FROM checkout_customer_info WHERE checkout_session_id = $1 LIMIT 1`,
              [order.checkoutSessionId],
            )
          : Promise.resolve([]),
        order.customerId
          ? this.dataSource.query(`SELECT full_name, username FROM customers WHERE id = $1`, [order.customerId])
          : Promise.resolve([]),
      ]);
      const ig = customer[0];
      await this.telegram.notifyNewOrder({
        tenantId,
        orderId,
        items: items.map((i) => ({
          title: i.title,
          color: i.color,
          size: i.size,
          qty: Number(i.qty),
          unitPrice: i.unit_price != null ? Number(i.unit_price) : null,
        })),
        totalAmount: Number(order.totalAmount ?? 0),
        currency: order.currency,
        delivery: delivery[0]
          ? {
              fullName: delivery[0].full_name,
              phone: delivery[0].phone,
              city: delivery[0].city,
              branch: delivery[0].branch,
              paymentMethod: delivery[0].payment_method,
              comment: delivery[0].comment,
            }
          : null,
        customerName: [ig?.full_name, ig?.username && `@${ig.username}`].filter(Boolean).join(' ') || 'Клієнт',
      });
    } catch (err) {
      this.logger.error(`Order ${orderId} follow-up (sync / notification) failed: ${err}`);
    }
  }

  private async writeTrace(
    input: TurnRunInput,
    conversation: ConversationRow,
    history: AgentHistoryEntry[],
    startedAt: Date,
    traceId: string,
    agentResult: AgentTurnResult | null,
    messages: OutgoingMessage[],
    handoff: TurnHandoff | null,
    orderId: string | null,
    error: string | null,
    /**
     * `silentReason`: a silence decided outside the agent (the engagement rules, a failure before the first reply);
     * it makes the decision `silent` even with an error. `engagement`: the rule that decided, for the trace.
     * `teamQuestions`: the question this turn put to the team (no number in a dry run, which records none), the
     * answers it passed on (stage 3c), and what it told the team about a current client (`recorded` false in a dry run,
     * stage 3e).
     */
    extra: {
      silentReason?: string;
      engagement?: EngagementDecision | null;
      teamQuestions?: {
        asked?: { number: number | null; about: string; question: string };
        relayed?: number[];
        told?: { note: string; recorded: boolean };
      };
      /** The reply was held for the team's approval (hybrid mode): the decision is `draft`. */
      draft?: { id: string; round: number };
      /** An approved draft was committed: who approved it, and the trace of the turn that drafted it. */
      approval?: { draftId: string; by: string | null; round: number; draftTraceId: string | null };
      /** A reminder turn (stage 7). */
      followUp?: PendingFollowUp | null;
    } = {},
  ): Promise<void> {
    await this.traces.persistAgentTurn({
      traceId,
      source: input.source,
      mode: input.mode,
      tenantId: input.tenantId,
      conversationId: conversation.id,
      customerId: conversation.customer_id,
      startedAt,
      inboundMessageText: trailingCustomerText(history) || null,
      inboundMediaRef: input.mediaReference ? { ...input.mediaReference } : null,
      decision: extra.silentReason
        ? 'silent'
        : extra.draft
          ? 'draft'
          : error && !agentResult && !extra.approval
          ? 'error'
          : agentResult?.silence
            ? 'silent'
            : handoff
              ? 'handoff'
              : orderId
                ? 'create_draft_order'
                : 'reply',
      handoffReason: handoff?.reason ?? null,
      silentReason: extra.silentReason ?? agentResult?.silence?.reason ?? null,
      ...(extra.engagement && { engagement: extra.engagement }),
      ...(extra.teamQuestions && { teamQuestions: extra.teamQuestions }),
      ...(extra.draft && { draft: extra.draft }),
      ...(extra.approval && { approval: extra.approval }),
      ...(extra.followUp && { followUp: { id: extra.followUp.id, quietSince: extra.followUp.quietSince.toISOString() } }),
      history,
      messages,
      agentResult,
      error,
    });
  }
}

/** The rule and verdict a turn result carries; nothing for a profile without engagement. */
function engagementOf(decision: EngagementDecision | null | undefined): Pick<TurnRunResult, 'engagement'> {
  return decision ? { engagement: { rule: decision.rule, ...(decision.verdict && { verdict: decision.verdict }) } } : {};
}

function orderSource(source: TraceSource): string {
  if (source === 'demo_widget') return 'demo';
  if (source === 'simulator_cli' || source === 'simulator_scenario' || source === 'live_console') return 'simulator';
  if (source === 'owner_test') return 'test';
  return 'instagram_ai';
}

/** What the customer's new messages pointed at, for the resolver: a photo by its id; a story or post with its copy, caption and flags. */
function mediaReferences(attachments: MessageAttachment[]): MediaReference[] {
  return attachments
    .filter((a) => MATCHABLE.has(a.type) && !a.error)
    .map((a) =>
      a.type === 'customer_photo'
        ? { type: a.type, mediaId: a.mediaId }
        : {
            type: a.type,
            mediaId: a.mediaId,
            ...(a.url && { url: a.url, image: a.image }),
            ...(a.caption && { caption: a.caption }),
            ...(a.foreign && { foreign: true }),
            ...(a.reel && { reel: true }),
          },
    );
}
