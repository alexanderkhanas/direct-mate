import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, LessThanOrEqual, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { ConnectionType, ConversationStatus, MessageRole } from '@direct-mate/shared';
import { ConversationsService } from '../../conversations/conversations.service';
import { Conversation } from '../../conversations/entities/conversation.entity';
import { Customer } from '../../conversations/entities/customer.entity';
import type { MessageAttachment } from '../../conversations/entities/message.entity';
import { TurnRunner, TurnRunResult } from '../../conversations/turn-runner.service';
import { EngagementService } from '../../conversations/engagement/engagement.service';
import { AgentStoreSettingsService, type AgentStoreSettings } from '../../agent/store-settings.service';
import { profileRunner } from '../../agent/profiles/agent-profile';
import { drawReplyDelaySeconds, replyDelayOf, replyDelayRangeOf } from '../../agent/profiles/agency/agency-config';
import { CustomerMediaService } from '../../customer-media/customer-media.service';
import { ContentMediaService } from '../../content-media/content-media.service';
import { VoiceMessagesService } from '../../customer-media/voice-messages.service';
import { IntegrationsService } from '../../integrations/integrations.service';
import { Connection } from '../../integrations/entities/connection.entity';
import { HandoffNoticesService } from '../../notifications/handoff-notices.service';
import { LearningObserverService } from '../../screenshot-training/learning-observer.service';
import { TeamQuestionsService } from '../../team-questions/team-questions.service';
import { CryptoService } from '../../../common/crypto.service';
import { returnedRows } from '../../../common/db';
import { withRetry } from '../../../common/retry';
import { igAccountOf } from '../../integrations/ig-account';
import { InstagramCommentService } from './instagram-comment.service';
import { ReplyDraftsService } from '../../reply-drafts/reply-drafts.service';
import { FollowUpsService } from '../../follow-ups/follow-ups.service';
import { InstagramSender, SendStoppedError, splitForInstagram } from './instagram-sender.service';
import { ReplyRecoveryService } from './reply-recovery.service';
import { isPermanent } from './webhook-errors';

interface MetaAttachment {
  type: string;
  /** `title` is a shared post's or reel's caption. */
  payload?: { url?: string; ig_post_media_id?: string; reel_video_id?: string; title?: string };
}

interface MetaMessagingEvent {
  sender?: { id: string };
  recipient?: { id: string };
  message?: {
    mid: string;
    text?: string;
    is_echo?: boolean;
    /** Set on echoes of messages an app sent; compared with our META_APP_ID. */
    app_id?: string | number;
    reply_to?: { mid?: string; story?: { id: string; url?: string } };
    attachments?: MetaAttachment[];
  };
  message_edit?: { mid: string; num_edit: number };
  timestamp: number;
}

// Comment webhook payload (field-based change, not a messaging event).
// Arrives under entry[].changes when someone comments on a post/reel.
export interface CommentChangeValue {
  from?: { id: string; username?: string };
  media?: { id: string; media_product_type?: string };
  id: string; // the comment id
  parent_id?: string;
  text?: string;
}

interface MetaWebhookChange {
  field: string;
  value: CommentChangeValue;
}

interface MetaMessagingEntry {
  id?: string;
  time?: number;
  messaging?: MetaMessagingEvent[];
  changes?: MetaWebhookChange[];
}

interface MetaWebhookPayload {
  object: string;
  entry: MetaMessagingEntry[];
}

/** A contact's message as the webhook, or a fetch of it, gives it. */
interface InboundMessage {
  senderId: string;
  recipientId: string;
  mid: string;
  text: string;
  message?: MetaMessagingEvent['message'];
}

/** The same message once it is in the database, with what the work after the save needs. */
interface SavedMessage {
  connection: Connection;
  settings: AgentStoreSettings;
  customer: Customer;
  conversation: Conversation;
  messageId: string;
  senderId: string;
  text: string;
  attachments: MessageAttachment[];
}

interface DueConversation {
  id: string;
  tenant_id: string;
  customer_id: string;
  channel_account_id: string | null;
  reply_rerun: boolean;
  /** When this claim took it, as Postgres writes it: what `ReplyRecoveryService.settled` clears. */
  owed_since: string;
}

const POLL_MS = 1_000;
/** How long a stop waits for the work already begun. Shorter than the API's `stop_grace_period` in docker-compose.prod.yml. */
const DRAIN_MS = 100_000;
/** How often the replies a crash left undone are looked for. */
const SWEEP_EVERY_MS = 60_000;
/** Conversations answered at once; more wait for the next poll. */
const MAX_CONCURRENT_RUNS = 10;
/** A run that found the conversation leased tries again this much later. */
/** How long a hybrid store waits after a contact's last message before drafting, unless it set its own delay. */
const HYBRID_WAIT_SECONDS = 30;
const BUSY_RETRY_SECONDS = 2;
/** Images sent with one reply: each is its own DM, so a product list shouldn't arrive as N notifications. */
const MAX_IMAGES_PER_MESSAGE = 4;
/** An echo whose id we don't know yet is checked again after this, in case our send response is still in flight. */
const ECHO_RECHECK_MS = 3_000;
/** A shop's agent stays out of a chat this long after a manager's message there (an agency: its own setting). */
const SHOP_MANAGER_PAUSE_MS = 30 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
/** Attachment types that are a reaction, not a message: nothing to answer. */
const IGNORED_ATTACHMENTS = new Set(['like_heart', 'reaction']);

/** A shared post or reel: its media id (else the link stands in for it), the link to copy it from, its caption. */
function shared(mediaId: string | undefined, payload: MetaAttachment['payload']): MessageAttachment {
  const url = payload?.url;
  const caption = payload?.title?.trim();
  return {
    type: 'post_share',
    mediaId: mediaId ?? url ?? 'unknown',
    ...(url && { sourceUrl: url }),
    ...(caption && { caption }),
  };
}

/**
 * Instagram DMs on the v2 agent (implementation plan, Phase 4).
 *
 * - **Intake.** Each webhook message is saved once: a redelivered `mid` is
 *   dropped by the unique index. Every attachment is recorded, and photos are
 *   copied (Instagram's links expire); a story, post or reel the customer
 *   replied to or shared starts being copied for the agent to look at. Then
 *   the conversation's reply timer (`reply_due_at`) is pushed out by the
 *   debounce window.
 * - **Answering.** A poller claims due conversations with one atomic UPDATE
 *   and runs each through the TurnRunner: live for active stores, dry run for
 *   learning ones. A run dropped because the customer wrote again is re-run
 *   once with everything; that re-run sends what it writes.
 * - **Delivery.** Messages go out in order (photos before the reply text);
 *   every id Meta returns is recorded. A text that can't be sent is marked
 *   failed, left out of the agent's history, and handed to a manager.
 * - **Echoes.** Instagram echoes every message the account sends. Ours are
 *   recognised by id (or app id, or the text of a reply we just sent); any
 *   other is a manager writing from the Instagram app, which pauses the bot.
 */
/** DMs are kept only once the owner allowed reading the Direct or replying (`DirectPermissionsService`). */
function keepsDirect(settings: { directRead: boolean; directReply: boolean }): boolean {
  return settings.directRead || settings.directReply;
}

@Injectable()
export class InstagramService implements OnModuleInit, OnModuleDestroy, BeforeApplicationShutdown {
  private readonly logger = new Logger(InstagramService.name);
  private pollInterval: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private readonly running = new Set<string>();
  /** Everything begun and not finished: a stop waits for it (`beforeApplicationShutdown`). */
  private readonly inFlight = new Set<Promise<unknown>>();
  private stopping = false;
  /** Per sender: messages being saved, and the work after the save (`intake`). */
  private readonly saveQueues = new Map<string, Promise<void>>();
  private readonly intakeQueues = new Map<string, Promise<void>>();
  private lastPrune = 0;
  private lastSweep = 0;

  constructor(
    private readonly config: ConfigService,
    private readonly conversationsService: ConversationsService,
    private readonly integrationsService: IntegrationsService,
    private readonly cryptoService: CryptoService,
    private readonly handoffNotices: HandoffNoticesService,
    @InjectRepository(Conversation)
    private readonly conversationRepo: Repository<Conversation>,
    private readonly learningObserver: LearningObserverService,
    private readonly commentService: InstagramCommentService,
    private readonly dataSource: DataSource,
    private readonly turnRunner: TurnRunner,
    private readonly storeSettings: AgentStoreSettingsService,
    private readonly media: CustomerMediaService,
    private readonly sender: InstagramSender,
    private readonly contentMedia: ContentMediaService,
    private readonly voice: VoiceMessagesService,
    private readonly engagement: EngagementService,
    private readonly teamQuestions: TeamQuestionsService,
    private readonly replyDrafts: ReplyDraftsService,
    private readonly followUps: FollowUpsService,
    private readonly recovery: ReplyRecoveryService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Recover auto-resume: release overdue conversations, keep future ones
    await this.autoResumeExpired();
    this.pollInterval = setInterval(() => void this.track(this.poll()), POLL_MS);
  }

  /** The process is stopping (a deploy): no reply is begun any more. */
  onModuleDestroy(): void {
    this.stopping = true;
    if (this.pollInterval) clearInterval(this.pollInterval);
  }

  /**
   * Waits for the replies being written and sent, and the messages being saved, before the database closes. Webhooks
   * are still taken meanwhile: their messages are saved and their reply timers set, and the new process answers them.
   */
  async beforeApplicationShutdown(): Promise<void> {
    if (this.inFlight.size === 0) return;
    const deadline = Date.now() + DRAIN_MS;
    this.logger.log(`Stopping: waiting for ${this.running.size} repl${this.running.size === 1 ? 'y' : 'ies'} and what is being saved`);
    while (this.inFlight.size > 0 && Date.now() < deadline) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(resolve, deadline - Date.now());
      });
      await Promise.race([Promise.all([...this.inFlight]), timeout]);
      clearTimeout(timer);
    }
    if (this.inFlight.size > 0) this.logger.warn(`Stopped with ${this.running.size} reply(ies) unfinished`);
  }

  /** Remembers work begun in the background until it ends, however it ends. Returns it unchanged. */
  private track<T>(work: Promise<T>): Promise<T> {
    const ended: Promise<unknown> = work.then(
      () => this.inFlight.delete(ended),
      () => this.inFlight.delete(ended),
    );
    this.inFlight.add(ended);
    return work;
  }

  /**
   * Meta signs each delivery with the secret of the app the account subscribed
   * through: the Meta app's for Unified Login, the Instagram app's for
   * Instagram Login. Either one is ours.
   */
  verifySignature(rawBody: Buffer, signature: string): boolean {
    const secrets = [this.config.get<string>('meta.appSecret'), this.config.get<string>('meta.instagramAppSecret')].filter(
      (s): s is string => !!s,
    );
    if (secrets.length === 0) {
      this.logger.error('Neither META_APP_SECRET nor INSTAGRAM_APP_SECRET is configured — rejecting webhook');
      return false;
    }
    const given = Buffer.from(signature);
    return secrets.some((secret) => {
      const wanted = Buffer.from(`sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`);
      return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
    });
  }

  verifyWebhook(mode: string, token: string, challenge: string): string {
    const verifyToken = this.config.get<string>('meta.webhookVerifyToken') ?? '';
    if (mode === 'subscribe' && token === verifyToken) {
      return challenge;
    }
    throw new UnauthorizedException('Webhook verification failed');
  }

  // ─── Webhook ────────────────────────────────────────────────────

  /**
   * Ends once every message in the delivery is in the database, and throws when one couldn't be saved but may be on a
   * second try: the controller then has Meta send the delivery again (what was saved is dropped by its `mid`).
   * Everything else runs on in the background.
   */
  async handleWebhook(payload: MetaWebhookPayload): Promise<void> {
    if (payload.object !== 'instagram') return;

    const saves: Array<Promise<void>> = [];
    for (const entry of payload.entry ?? []) {
      const entryId = entry.id ?? '';

      for (const messaging of entry.messaging ?? []) {
        const message = messaging.message;
        if (message?.is_echo) {
          // Not awaited: an unknown echo waits a few seconds before it is judged.
          void this.track(this.handleEcho(messaging, entryId)).catch((err) =>
            this.logger.error(`Echo handling failed: ${(err as Error).message}`),
          );
          continue;
        }

        if (message && messaging.sender && messaging.recipient) {
          saves.push(
            this.intake({
              senderId: messaging.sender.id,
              recipientId: messaging.recipient.id,
              mid: message.mid,
              text: message.text ?? '',
              message,
            }),
          );
          continue;
        }

        // message_edit with num_edit=0 is a new message in dev mode (no text in payload)
        if (messaging.message_edit && messaging.message_edit.num_edit === 0) {
          void this.track(this.ingestEditedMessage(entryId, messaging.message_edit.mid));
        }
      }

      // Field-based changes (comments). Fire-and-forget per change: one bad
      // comment must never abort the rest of the batch.
      for (const change of entry.changes ?? []) {
        if (change.field !== 'comments') continue;
        void this.track(this.commentService.handleComment(entryId, change.value)).catch((err) =>
          this.logger.error('handleComment failed', (err as Error).message),
        );
      }
    }

    const failures = (await Promise.allSettled(saves)).flatMap((s) => (s.status === 'rejected' ? [s.reason as Error] : []));
    for (const err of failures) {
      this.logger.error(`A message wasn't saved (${isPermanent(err) ? 'given up' : 'Meta will resend it'}): ${err.message}`);
    }
    const worthResending = failures.find((err) => !isPermanent(err));
    if (worthResending) throw worthResending;
  }

  /**
   * Two queues per sender, both in arrival order, so a burst doesn't open two conversations. The first saves the
   * message: the promise returned, which the answer to Meta waits for. The second does the rest (`afterSave`).
   */
  private intake(inbound: InboundMessage): Promise<void> {
    const key = `${inbound.senderId}:${inbound.recipientId}`;
    const saved = this.inTurn(this.saveQueues, key, () =>
      withRetry(() => this.save(inbound), { label: 'instagram-save', maxAttempts: 2, baseDelayMs: 300 }),
    );
    this.inTurn(this.intakeQueues, key, async () => {
      const message = await saved.catch(() => null);
      if (message) await this.afterSave(message);
    }).catch((err) => this.logger.error(`Intake failed for ${key}: ${(err as Error).message}`));
    const result = saved.then(() => undefined);
    // The webhook reports it; without this, one that stopped listening would leave the rejection unhandled.
    result.catch(() => undefined);
    return result;
  }

  /** Runs `task` once everything queued before it under this key has ended, however it ended. */
  private inTurn<T>(queues: Map<string, Promise<void>>, key: string, task: () => Promise<T>): Promise<T> {
    const work = (queues.get(key) ?? Promise.resolve()).then(task);
    const ended: Promise<void> = work
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (queues.get(key) === ended) queues.delete(key);
      });
    queues.set(key, ended);
    void this.track(ended);
    return work;
  }

  // ─── Intake ─────────────────────────────────────────────────────

  /** Saves a contact's message, with only what that needs. Null when there is nothing to keep, or it is kept already. */
  private async save(params: InboundMessage): Promise<SavedMessage | null> {
    const connection = await this.integrationsService.findByExternalAccountId(
      params.recipientId,
      ConnectionType.Instagram,
    );
    if (!connection) {
      // Sender and recipient swapped means we are the sender: our own outbound message.
      const own = await this.integrationsService.findByExternalAccountId(params.senderId, ConnectionType.Instagram);
      if (!own) this.logger.warn(`No connected Instagram account for ${params.recipientId} — skipping`);
      return null;
    }
    const tenantId = connection.tenantId;

    // Until the owner allows reading the Direct or replying, a DM isn't kept: not saved, its media not fetched.
    const settings = await this.storeSettings.load(tenantId);
    if (!keepsDirect(settings)) {
      this.logger.log(`DM to ${tenantId} not kept: the owner hasn't allowed reading or replying`);
      return null;
    }

    const attachments = await this.parseAttachments(tenantId, params.message);
    const text = params.text.trim();
    if (!text && attachments.length === 0) return null;

    const customer = await this.conversationsService.findOrCreateCustomer(tenantId, 'instagram', params.senderId);
    const { conversation } = await this.conversationsService.findOrCreateConversation(
      tenantId,
      customer.id,
      'instagram',
      params.recipientId,
    );

    const messageId = await this.conversationsService.saveChannelMessage(
      conversation.id,
      tenantId,
      MessageRole.User,
      text,
      params.mid,
      attachments.length > 0 ? attachments : null,
      { owesReply: true },
    );
    if (!messageId) {
      this.logger.log(`Duplicate delivery of ${params.mid} dropped`);
      return null;
    }
    return { connection, settings, customer, conversation, messageId, senderId: params.senderId, text, attachments };
  }

  /** What follows a saved message: the contact's name, copies of what it carries, and last the reply timer. */
  private async afterSave(saved: SavedMessage): Promise<void> {
    const { connection, settings, customer, conversation, messageId, text, attachments } = saved;
    const tenantId = connection.tenantId;

    // Before the timer: the agency's never-answer list goes by username.
    if (!customer.username) await this.fetchProfile(connection, customer.id, saved.senderId);
    // A story, post or reel is copied in the background (a video takes seconds), and a voice message transcribed; the
    // turn waits for both in TurnRunner.
    this.contentMedia.startForMessage(tenantId, conversation.id, messageId, attachments);
    this.voice.startForMessage(tenantId, conversation.id, messageId, attachments);
    // Copy photos before arming the timer, so the agent never runs without them. Each is written into its own place
    // in the list, so a content copy written meanwhile stays.
    await Promise.all(
      attachments.map(async (a, index) => {
        if (a.type !== 'customer_photo' || a.url || a.error) return;
        const stored = await this.media.attachmentFor(tenantId, a);
        await this.dataSource.query(
          `UPDATE messages SET attachments = jsonb_set(attachments, ARRAY[$2::text], $3::jsonb)
            WHERE id = $1 AND jsonb_typeof(attachments) = 'array'`,
          [messageId, String(index), JSON.stringify(stored)],
        );
      }),
    );

    if (settings.operatingMode === 'learning' && text) {
      this.learningObserver.recordCustomerMessage(conversation.id, text);
    }

    // A reply held for the team's approval no longer answers what the contact said last (hybrid mode): its card says
    // so at once, and the turn this message starts drafts a new one.
    if (this.holdsReplies(settings)) {
      await this.replyDrafts
        .contactWrote(tenantId, conversation.id)
        .catch((err) => this.logger.warn(`Marking the held draft of ${conversation.id} stale failed: ${(err as Error).message}`));
    }
    // A reminder not yet sent is no longer needed, and one that went out is answered (stage 7).
    if (profileRunner(settings.profile)?.followUps) {
      await this.followUps
        .contactWrote(tenantId, customer.id)
        .catch((err) => this.logger.warn(`Recording the contact's answer to a reminder failed: ${(err as Error).message}`));
    }
    const wait = this.replyDelaySeconds(settings);
    const drawn = this.drawnDelaySeconds(settings);
    if (drawn === null) {
      await this.dataSource.query(
        `UPDATE conversations SET reply_due_at = now() + make_interval(secs => $2) WHERE id = $1`,
        [conversation.id, wait],
      );
      return;
    }
    // The store answers some minutes after the contact wrote (`engagement.replyDelayMinutes`): the first message
    // still without a reply sets that time; more messages before it only keep the short wait after the last one, so
    // someone who keeps writing doesn't push the reply back each time. A message that arrives while the reply is
    // being written (no timer, the turn holds the conversation) is a later one too: that turn is dropped and run
    // again, and the reply shouldn't wait the whole delay a second time.
    await this.dataSource.query(
      `UPDATE conversations
          SET reply_due_at = CASE
                WHEN reply_due_at IS NULL AND (processing_until IS NULL OR processing_until <= now())
                  THEN now() + make_interval(secs => $3)
                ELSE greatest(COALESCE(reply_due_at, now()), now() + make_interval(secs => $2))
              END
        WHERE id = $1`,
      [conversation.id, wait, Math.max(drawn, wait)],
    );
  }

  /**
   * The store's own reply delay for this message, drawn from `engagement.replyDelayMinutes`; null when the reply
   * waits only the short delay: a shop, a store with no range, and any mode but active (a learning draft gains
   * nothing by waiting).
   */
  private drawnDelaySeconds(settings: AgentStoreSettings): number | null {
    if (settings.operatingMode !== 'active' || !profileRunner(settings.profile)?.engagement) return null;
    const range = replyDelayRangeOf(settings.agencyConfig);
    return range ? drawReplyDelaySeconds(range) : null;
  }

  /**
   * How long after a contact's last message the reply is due: `INSTAGRAM_DEBOUNCE_MS` (5 s), or for a profile with
   * engagement (the agency) its own `engagement.replyDelaySeconds` when set: one considered reply to a burst.
   */
  private replyDelaySeconds(settings: AgentStoreSettings): number {
    const debounceMs = this.config.get<number>('instagram.debounceMs') ?? 5000;
    if (!profileRunner(settings.profile)?.engagement) return debounceMs / 1000;
    // In hybrid mode every turn posts a card to the team: a longer wait folds a burst into one draft.
    return replyDelayOf(settings.agencyConfig) ?? (this.holdsReplies(settings) ? HYBRID_WAIT_SECONDS : debounceMs / 1000);
  }

  /** The store is in hybrid mode and its profile works in it: replies are held for the team's approval (stage 6). */
  private holdsReplies(settings: AgentStoreSettings): boolean {
    return settings.operatingMode === 'hybrid' && !!profileRunner(settings.profile)?.approval;
  }

  /**
   * What a message carried besides text. Photos are recorded here and copied
   * after the row is saved; so is a story, post or reel, with the webhook's
   * link to it and any caption the payload carries.
   */
  private async parseAttachments(
    tenantId: string,
    message: MetaMessagingEvent['message'] | undefined,
  ): Promise<MessageAttachment[]> {
    if (!message) return [];
    const out: MessageAttachment[] = [];

    if (message.reply_to?.story?.id) {
      const story = message.reply_to.story;
      out.push({ type: 'story_reply', mediaId: story.id, ...(story.url && { sourceUrl: story.url }) });
    } else if (message.reply_to?.mid) {
      // A quote-reply to an earlier message in the thread (not a post).
      const quoted = await this.sender.messageText(tenantId, message.reply_to.mid).catch(() => null);
      out.push({ type: 'quoted_message', mediaId: message.reply_to.mid, ...(quoted && { quotedText: quoted }) });
    }

    for (const a of message.attachments ?? []) {
      if (IGNORED_ATTACHMENTS.has(a.type)) continue;
      const url = a.payload?.url;
      switch (a.type) {
        case 'image':
        case 'animated_image':
          out.push(url ? { type: 'customer_photo', mediaId: url } : { type: 'customer_photo', mediaId: 'unknown', error: 'download_failed' });
          break;
        case 'video':
          out.push({ type: 'customer_video', mediaId: url ?? 'unknown' });
          break;
        case 'audio':
          out.push({ type: 'customer_audio', mediaId: url ?? 'unknown' });
          break;
        case 'share':
        case 'ig_post':
          out.push(shared(a.payload?.ig_post_media_id, a.payload));
          break;
        case 'ig_reel':
        case 'reel':
          out.push({ ...shared(a.payload?.reel_video_id ?? a.payload?.ig_post_media_id, a.payload), reel: true });
          break;
        case 'story_mention':
          out.push({ type: 'story_mention', mediaId: url ?? 'unknown' });
          break;
        default:
          this.logger.warn(`Unrecognised Instagram attachment type "${a.type}" — recorded as a file`);
          out.push({ type: 'customer_file', mediaId: url ?? a.type });
      }
    }
    return out;
  }

  /** Dev-mode quirk: a new message arrives as message_edit with no text, so it is fetched. */
  private async ingestEditedMessage(entryId: string, mid: string): Promise<void> {
    const connection = await this.integrationsService.findByExternalAccountId(entryId, ConnectionType.Instagram);
    const account = connection && igAccountOf(connection, this.cryptoService);
    if (!connection || !account) return;
    try {
      const res = await fetch(`${account.api}/${mid}?fields=from,to,message`, {
        headers: { Authorization: `Bearer ${account.token}` },
      });
      if (!res.ok) {
        this.logger.warn(`Failed to fetch message ${mid}: ${res.status} - ${await res.text()}`);
        return;
      }
      const data = (await res.json()) as { from?: { id: string }; to?: { data?: Array<{ id: string }> }; message?: string };
      const senderId = data.from?.id;
      const recipientId = data.to?.data?.[0]?.id;
      if (!data.message || !senderId || !recipientId) return;
      if (senderId === entryId || senderId === connection.externalAccountId) return; // our own message
      await this.intake({ senderId, recipientId, mid, text: data.message });
    } catch (err) {
      this.logger.error(`Error fetching message ${mid}: ${(err as Error).message}`);
    }
  }

  /** The customer's Instagram username and name, once. Never fails intake. */
  private async fetchProfile(connection: Connection, customerId: string, igUserId: string): Promise<void> {
    try {
      const account = igAccountOf(connection, this.cryptoService);
      if (!account) return;
      const res = await fetch(`${account.api}/${igUserId}?fields=username,name`, {
        headers: { Authorization: `Bearer ${account.token}` },
        // The reply timer waits for this.
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return;
      const profile = (await res.json()) as { username?: string; name?: string };
      await this.conversationsService.updateCustomer(customerId, {
        username: profile.username ?? null,
        fullName: profile.name ?? null,
      });
    } catch {
      // Non-critical — continue without username
    }
  }

  // ─── Answering ──────────────────────────────────────────────────

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.answerDue();
      await this.autoResumeExpired();
      if (Date.now() - this.lastSweep > SWEEP_EVERY_MS) {
        this.lastSweep = Date.now();
        await this.recoverLost();
      }
      if (Date.now() - this.lastPrune > PRUNE_EVERY_MS) {
        this.lastPrune = Date.now();
        await this.sender.pruneSentIds();
      }
    } catch (err) {
      this.logger.error(`Poll failed: ${(err as Error).message}`);
    } finally {
      this.polling = false;
    }
  }

  /** What a crash or an outage left undone: replies never written, and replies written but never sent. */
  private async recoverLost(): Promise<void> {
    const running = [...this.running];
    await this.recovery.rearm(running);
    for (const reply of await this.recovery.unsent(running)) {
      this.logger.warn(`A reply in conversation ${reply.id} was cut off before it was sent`);
      await this.handOffUndelivered(
        reply,
        `Відповідь AI-агента могла не дійти в Instagram: надсилання перервалося. Перевірте чат. Текст: «${reply.text.slice(0, 300)}»`,
      ).catch((err) => this.logger.error(`Handing over ${reply.id} failed: ${(err as Error).message}`));
    }
  }

  /** Claim conversations whose reply is due — atomically, so no two pollers answer one — and answer each. */
  private async answerDue(): Promise<void> {
    if (this.stopping) return;
    const capacity = MAX_CONCURRENT_RUNS - this.running.size;
    if (capacity <= 0) return;
    const due = returnedRows<DueConversation>(
      await this.dataSource.query(
        `UPDATE conversations SET reply_due_at = NULL, reply_owed_since = now()
          WHERE id IN (
            SELECT id FROM conversations
             WHERE reply_due_at <= now()
             ORDER BY reply_due_at
             LIMIT $1
             FOR UPDATE SKIP LOCKED)
          RETURNING id, tenant_id, customer_id, channel_account_id, reply_rerun, reply_owed_since::text AS owed_since`,
        [capacity],
      ),
    );
    for (const conversation of due) {
      this.running.add(conversation.id);
      void this.track(this.answer(conversation).finally(() => this.running.delete(conversation.id)));
    }
  }

  /** Answers a claimed conversation. A failure that got past the runner leaves the reply owed, to be tried again. */
  private async answer(conversation: DueConversation): Promise<void> {
    try {
      await this.answerNow(conversation);
      await this.recovery.settled(conversation.id, conversation.owed_since);
    } catch (err) {
      this.logger.error(`Answering conversation ${conversation.id} failed: ${(err as Error).message}`);
    }
  }

  private async answerNow(conversation: DueConversation): Promise<void> {
    const settings = await this.storeSettings.load(conversation.tenant_id);
    if (settings.operatingMode === 'hybrid') {
      // A profile that can't hold replies never falls back to sending them unapproved.
      if (this.holdsReplies(settings)) await this.answerHeld(conversation);
      else this.logger.warn(`Conversation ${conversation.id} skipped: tenant ${conversation.tenant_id} is in hybrid mode, which its profile can't run`);
      return;
    }
    const learning = settings.operatingMode === 'learning';
    const result = await this.turnRunner.run({
      tenantId: conversation.tenant_id,
      conversationId: conversation.id,
      mode: learning ? 'dry_run' : 'live',
      source: learning ? 'instagram_dry_run' : 'instagram',
      supersede: !learning && !conversation.reply_rerun,
    });

    if (result.status === 'busy') {
      await this.dataSource.query(
        `UPDATE conversations SET reply_due_at = COALESCE(reply_due_at, now() + make_interval(secs => $2)) WHERE id = $1`,
        [conversation.id, BUSY_RETRY_SECONDS],
      );
      return;
    }
    if (result.status === 'superseded') {
      // The new message armed the timer already; COALESCE covers a race where it didn't.
      await this.dataSource.query(
        `UPDATE conversations SET reply_rerun = true, reply_due_at = COALESCE(reply_due_at, now()) WHERE id = $1`,
        [conversation.id],
      );
      return;
    }
    if (conversation.reply_rerun) {
      await this.dataSource.query(`UPDATE conversations SET reply_rerun = false WHERE id = $1`, [conversation.id]);
    }

    if (learning) {
      this.recordLearning(conversation.id, result);
      return;
    }
    if (result.messages.length > 0) await this.deliver(conversation, result);
  }

  /**
   * Hybrid mode (stage 6): the reply goes out only after the team approves it in Telegram. `ReplyDraftsService.next`
   * says what this conversation needs now: an ordinary turn whose reply is held as a draft, the rework the team asked
   * for, the send of an approved draft whose time has come, or nothing yet. A held turn sends nothing itself: its
   * handoffs are silent, and its reply waits in the draft.
   */
  private async answerHeld(conversation: DueConversation): Promise<void> {
    const tenantId = conversation.tenant_id;
    const step = await this.replyDrafts.next(tenantId, conversation.id);
    if (step.do === 'idle') return;
    if (step.do === 'wait') {
      // Not yet: come back when the approved reply is due (or its send has ended), unless a message re-armed it sooner.
      await this.dataSource.query(
        `UPDATE conversations SET reply_due_at = COALESCE(reply_due_at, $2::timestamptz) WHERE id = $1`,
        [conversation.id, step.until],
      );
      return;
    }
    if (step.do === 'send') {
      const result = await this.turnRunner.sendDraft({
        tenantId,
        conversationId: conversation.id,
        draftId: step.draftId,
        source: 'instagram',
      });
      if (result.status === 'busy') {
        await this.retrySoon(conversation.id);
        return;
      }
      // Anything but a reply was settled by the runner (dropped, paused, failed): nothing to send.
      if (result.status !== 'replied' || result.messages.length === 0) return;
      const how = await this.deliver(conversation, result);
      await this.replyDrafts.delivered(tenantId, step.draftId, how === 'stopped' ? 'paused' : how);
      return;
    }
    const result = await this.turnRunner.run({
      tenantId,
      conversationId: conversation.id,
      mode: 'live',
      source: 'instagram',
      supersede: !conversation.reply_rerun,
      hold: true,
      ...(step.do === 'revise' && { revise: { draftId: step.draftId } }),
    });
    if (result.status === 'busy') {
      await this.retrySoon(conversation.id);
      return;
    }
    if (result.status === 'superseded') {
      await this.dataSource.query(
        `UPDATE conversations SET reply_rerun = true, reply_due_at = COALESCE(reply_due_at, now()) WHERE id = $1`,
        [conversation.id],
      );
      return;
    }
    if (conversation.reply_rerun) {
      await this.dataSource.query(`UPDATE conversations SET reply_rerun = false WHERE id = $1`, [conversation.id]);
    }
    if (step.do !== 'revise') return;
    // A rework that ended without a reply to approve: its card says what the agent did instead.
    if (result.status === 'silent' || result.status === 'handed_off') {
      const into = result.status === 'handed_off' ? 'handoff' : result.silentReason === 'waiting_for_team' ? 'question' : 'silence';
      await this.replyDrafts.reworkEnded(tenantId, step.draftId, into);
    } else if (result.status === 'skipped' && result.skipReason !== 'draft_gone') {
      // The turn was turned down (a manager took the chat in the admin, the store was paused, the plan lapsed): the
      // draft would wait for a rework that never comes, so it is closed and its card says why.
      const reason = result.skipReason === 'human_in_control' ? 'manager' : result.skipReason === 'paused' ? 'paused' : 'mode';
      await this.replyDrafts.cancel(tenantId, step.draftId, reason);
    }
  }

  private async retrySoon(conversationId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE conversations SET reply_due_at = COALESCE(reply_due_at, now() + make_interval(secs => $2)) WHERE id = $1`,
      [conversationId, BUSY_RETRY_SECONDS],
    );
  }

  /**
   * Send the runner's messages in order. Photos are best-effort and go before
   * the text they illustrate, several as one album; a text that fails after retries stops the rest,
   * is marked failed, and hands the conversation to a manager.
   *
   * The store's mode is asked before every message that goes to Meta: «/stop» in its Telegram chat ends the send
   * there. What hadn't gone out is marked failed, so the agent's history doesn't claim it, and nobody is alarmed:
   * the team stopped it. Returns how it ended: `stopped` before anything reached the contact, `partly` after some of
   * it had.
   */
  private async deliver(conversation: DueConversation, result: TurnRunResult): Promise<'sent' | 'failed' | 'stopped' | 'partly'> {
    const connection = conversation.channel_account_id
      ? await this.integrationsService.findByExternalAccountId(conversation.channel_account_id, ConnectionType.Instagram)
      : null;
    const [customer]: Array<{ external_user_id: string }> = await this.dataSource.query(
      `SELECT external_user_id FROM customers WHERE id = $1`,
      [conversation.customer_id],
    );
    const ids = result.messages.map((m) => m.messageId).filter((id): id is string => !!id);
    const account = connection && igAccountOf(connection, this.cryptoService);
    if (!account || !customer) {
      this.logger.error(`Cannot send to Instagram for conversation ${conversation.id}: no connection token or customer`);
      await this.markFailed(ids);
      return 'failed';
    }
    const recipient = { id: customer.external_user_id };
    const proceed = () => this.sendingAllowed(conversation.tenant_id);

    for (const [i, message] of result.messages.entries()) {
      const ctx = {
        tenantId: conversation.tenant_id,
        conversationId: conversation.id,
        messageId: message.messageId ?? null,
        proceed,
      };
      let inText = false;
      try {
        // Several photos go as one album; best effort, the text still goes.
        await this.sender.sendImages(account, recipient, (message.imageUrls ?? []).slice(0, MAX_IMAGES_PER_MESSAGE), ctx);
        inText = true;
        const mids = await this.sender.sendText(account, recipient, message.text, ctx);
        if (message.messageId) {
          await this.dataSource.query(
            `UPDATE messages SET delivery_status = 'sent', external_message_id = COALESCE(external_message_id, $2) WHERE id = $1`,
            [message.messageId, mids[0] ?? null],
          );
        }
      } catch (err) {
        if (err instanceof SendStoppedError) {
          // A text the contact got the start of stays in the history as sent; the rest never reached them.
          const partSent = inText && err.sent.length > 0;
          this.logger.warn(`Sending stopped for conversation ${conversation.id}: the store was paused`);
          if (partSent && message.messageId) {
            await this.dataSource.query(`UPDATE messages SET delivery_status = 'sent' WHERE id = $1`, [message.messageId]);
          }
          await this.markFailed(result.messages.slice(partSent ? i + 1 : i).flatMap((m) => (m.messageId ? [m.messageId] : [])));
          return i > 0 || partSent ? 'partly' : 'stopped';
        }
        this.logger.error(`Sending to Instagram failed for conversation ${conversation.id}: ${(err as Error).message}`);
        await this.markFailed(result.messages.slice(i).flatMap((m) => (m.messageId ? [m.messageId] : [])));
        if (!result.handoff) {
          await this.handOffUndelivered(conversation, `AI-агент не зміг надіслати відповідь в Instagram: «${message.text.slice(0, 300)}»`);
        }
        return 'failed';
      }
    }
    return 'sent';
  }

  /** False once the store is paused: «/stop» reaches a reply already being sent. */
  private async sendingAllowed(tenantId: string): Promise<boolean> {
    const [row]: Array<{ operating_mode: string }> = await this.dataSource.query(
      `SELECT operating_mode FROM store_configs WHERE tenant_id = $1`,
      [tenantId],
    );
    return row?.operating_mode !== 'paused';
  }

  private async markFailed(messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return;
    await this.dataSource.query(`UPDATE messages SET delivery_status = 'failed' WHERE id = ANY($1)`, [messageIds]);
  }

  private async handOffUndelivered(
    conversation: Pick<DueConversation, 'id' | 'tenant_id' | 'customer_id'>,
    summary: string,
  ): Promise<void> {
    await this.conversationsService.escalate(conversation.id, 'send_failed');
    const [customer]: Array<{ full_name: string | null; username: string | null }> = await this.dataSource.query(
      `SELECT full_name, username FROM customers WHERE id = $1`,
      [conversation.customer_id],
    );
    await this.handoffNotices.send({
      tenantId: conversation.tenant_id,
      customerName: customer?.username ? `@${customer.username}` : customer?.full_name || 'Клієнт',
      reason: 'send_failed',
      conversationId: conversation.id,
      lastMessage: '',
      summary,
    });
  }

  private recordLearning(conversationId: string, result: TurnRunResult): void {
    const reply = result.messages.filter((m) => m.kind === 'reply').map((m) => m.text).join('\n') || null;
    const tools = [...new Set((result.agent?.steps ?? []).flatMap((s) => s.toolCalls.map((c) => c.toolName)))];
    this.learningObserver.recordBotAnalysis(conversationId, {
      classification: null,
      botReply: reply ?? (result.handoff ? `[handoff: ${result.handoff.reason}]` : null),
      templateScenario: result.handoff ? 'handoff' : tools.join(', ') || null,
    });
  }

  // ─── Echoes and manager replies ─────────────────────────────────

  /**
   * Instagram echoes every message the shop's account sends. Ours are known
   * by id; Meta's app id, when the echo carries one, and the text of a reply
   * we sent in the last two minutes cover an echo that beats our send
   * response. Anything else is a manager writing from the Instagram app.
   */
  private async handleEcho(messaging: MetaMessagingEvent, entryId: string): Promise<void> {
    const message = messaging.message!;
    if (await this.sender.isOwnMessage(message.mid)) return;
    // The Meta app's id on Unified Login, the Instagram app's on Instagram Login.
    const ourApps = [this.config.get<string>('meta.appId'), this.config.get<string>('meta.instagramAppId')].filter(Boolean);
    if (message.app_id != null && ourApps.includes(String(message.app_id))) return;

    const customerIgId = messaging.recipient?.id;
    if (!customerIgId) return;
    const connection = await this.integrationsService.findByExternalAccountId(entryId, ConnectionType.Instagram);
    if (!connection) return;
    // A manager's reply is the Direct too: not kept without the owner's permission.
    if (!keepsDirect(await this.storeSettings.load(connection.tenantId))) return;
    const customer = await this.conversationsService.findCustomer(connection.tenantId, 'instagram', customerIgId);
    if (!customer) return;
    const conversation = await this.conversationsService.findConversationByCustomer(
      connection.tenantId,
      customer.id,
      'instagram',
      entryId,
    );
    if (!conversation) return;

    const text = message.text?.trim() ?? '';
    if (text && (await this.matchesRecentBotText(conversation.id, text))) return;
    // An album's photos may echo under ids the send didn't return.
    if (!text && message.attachments?.length && this.sender.sentAlbumRecently(conversation.id)) return;
    await new Promise((r) => setTimeout(r, ECHO_RECHECK_MS));
    if (await this.sender.isOwnMessage(message.mid)) return;

    await this.handleManagerReply(connection.tenantId, conversation, message.mid, text, message);
  }

  /** The echo's text equals a message (or one of its Instagram-sized parts) the bot sent here just now. */
  private async matchesRecentBotText(conversationId: string, text: string): Promise<boolean> {
    const rows: Array<{ text: string | null }> = await this.dataSource.query(
      `SELECT text FROM messages
        WHERE conversation_id = $1 AND role = $2 AND created_at > now() - interval '2 minutes'`,
      [conversationId, MessageRole.Assistant],
    );
    return rows.some((r) => r.text && splitForInstagram(r.text).some((part) => part === text));
  }

  private async handleManagerReply(
    tenantId: string,
    conversation: Conversation,
    mid: string,
    text: string,
    message: MetaMessagingEvent['message'],
  ): Promise<void> {
    const attachments = await this.parseAttachments(tenantId, message);
    if (!text && attachments.length === 0) return;
    const saved = await this.conversationsService.saveChannelMessage(
      conversation.id,
      tenantId,
      MessageRole.Manager,
      text,
      mid,
      attachments.length > 0 ? attachments : null,
    );
    if (!saved) return; // a redelivered echo
    // The account mentioning the contact in its own story lands in their Direct as the account's message. It stays
    // as context, but nobody wrote to the contact: no pause, no ownership question, nothing of the agent's closed.
    if (!text && attachments.every((a) => a.type === 'story_mention')) {
      this.logger.log(`Story mention by the account in ${conversation.id}: kept, the agent isn't paused`);
      return;
    }

    const settings = await this.storeSettings.load(tenantId);
    if (settings.operatingMode === 'learning' && text) {
      await this.learningObserver.recordManagerReply(tenantId, conversation.id, text);
    }

    if (conversation.status !== ConversationStatus.HumanInControl) {
      await this.conversationsService.takeover(conversation.id, null, 'auto_detected');
      this.logger.log(`Manager reply detected → conversation ${conversation.id} set to human_in_control`);
    }
    await this.setAutoResumeDeadline(conversation.id, await this.managerPauseMs(tenantId, conversation, settings));
    // The manager has the contact now: a question the agent put to the team here is theirs (stage 3c).
    if (profileRunner(settings.profile)?.teamQuestions) {
      await this.teamQuestions
        .managerWrote(tenantId, conversation.id)
        .catch((err) => this.logger.warn(`Closing the team question of ${conversation.id} failed: ${(err as Error).message}`));
    }
    // And a reply held for the team's approval is dropped: the manager answered themselves (hybrid mode, stage 6).
    if (profileRunner(settings.profile)?.approval) {
      await this.replyDrafts
        .managerWrote(tenantId, conversation.id)
        .catch((err) => this.logger.warn(`Dropping the held draft of ${conversation.id} failed: ${(err as Error).message}`));
    }
    // A reminder not yet sent is dropped too: the conversation is the manager's (stage 7).
    if (profileRunner(settings.profile)?.followUps) {
      await this.followUps
        .managerWrote(tenantId, conversation.id)
        .catch((err) => this.logger.warn(`Dropping the reminder of ${conversation.id} failed: ${(err as Error).message}`));
    }
  }

  /**
   * How long the agent stays out after a manager's message: 30 minutes for a shop; for a profile with engagement (the
   * agency) the store's own pause, and once per contact the team's question «Цей чат завжди вестиме менеджер?»
   * (`EngagementService.managerReplied`).
   */
  private async managerPauseMs(tenantId: string, conversation: Conversation, settings: AgentStoreSettings): Promise<number> {
    if (!profileRunner(settings.profile)?.engagement) return SHOP_MANAGER_PAUSE_MS;
    const { pauseMs } = await this.engagement.managerReplied({
      tenantId,
      conversationId: conversation.id,
      customerId: conversation.customerId,
      settings,
    });
    return pauseMs;
  }

  private async autoResumeExpired(): Promise<void> {
    const expired = await this.conversationRepo.find({
      where: { status: ConversationStatus.HumanInControl, autoResumeAt: LessThanOrEqual(new Date()) },
    });
    for (const conv of expired) {
      try {
        await this.conversationsService.release(conv.id);
        await this.conversationRepo.update(conv.id, { autoResumeAt: null });
        this.logger.log(`Auto-resumed conversation ${conv.id} after timeout`);
      } catch (err) {
        this.logger.error(`Auto-resume failed for ${conv.id}`, err);
      }
    }
  }

  private async setAutoResumeDeadline(conversationId: string, delayMs = SHOP_MANAGER_PAUSE_MS): Promise<void> {
    const autoResumeAt = new Date(Date.now() + delayMs);
    await this.conversationRepo.update(conversationId, { autoResumeAt });
    this.logger.log(`Auto-resume set for ${conversationId} at ${autoResumeAt.toISOString()}`);
  }
}
