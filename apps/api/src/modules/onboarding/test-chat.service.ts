import { BadRequestException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { MessageDirection, MessageRole } from '@direct-mate/shared';
import { ConversationsService } from '../conversations/conversations.service';
import { TurnRunner, type TurnRunResult } from '../conversations/turn-runner.service';
import type { MessageAttachment } from '../conversations/entities/message.entity';
import { CustomerMediaService } from '../customer-media/customer-media.service';
import { TeamQuestionsService, type TeamAnswerAction } from '../team-questions/team-questions.service';
import { ScenarioRunner, type ScenarioIdentity } from '../testing/scenario-runner.service';
import { OnboardingService } from './onboarding.service';

/**
 * Who the owner is in their own test chat. The `test` channel keeps these
 * conversations (and the orders they place, source `test`) out of the inbox,
 * the order list and analytics.
 */
const OWNER_TEST: ScenarioIdentity = { externalUserId: 'owner-test', channel: 'test', channelAccountId: 'owner-test' };
/** Messages per store per hour: enough to try everything, not enough to run up a bill. */
const MAX_MESSAGES_PER_HOUR = 60;
/** Per store per 24 hours unless `TEST_CHAT_DAILY_LIMIT` says otherwise; 0 turns it off. */
const DEFAULT_DAILY_LIMIT = 100;

/** What a test turn shows the owner. */
export interface TestChatReply {
  messages: TestChatMessage[];
  handoff: boolean;
  /** `busy`, `skipped` or `silent` explain an empty `messages`. */
  status: TurnRunResult['status'];
  skipReason?: TurnRunResult['skipReason'];
  /** Why a `silent` turn (the agency agent) sent nothing: `waiting_for_team` when it asked its team (stage 3f). */
  silentReason?: string;
  /** The agency agent asked its team (stage 3c): recorded here, never sent from the test chat. */
  teamQuestion?: { number: number; question: string };
  /** The agency agent passed a current client's message on to its team (stage 3e): recorded here, never sent. */
  teamNotice?: { note: string };
  /** Why the turn handed off: a `complaint` (the agency, stage 3e) sends nothing at all, so the chat says why. */
  handoffReason?: string;
}

export interface TestChatMessage {
  role: 'customer' | 'bot';
  text: string;
  imageUrls?: string[];
  /** ISO time; the chat shows «Сьогодні 14:32» above the first message. */
  createdAt?: string;
}

/**
 * «Спробуйте свого AI-агента»: the owner writes as a customer and gets the real
 * agent's answers, before the bot is turned on. Runs in demo mode (nothing
 * leaves the system) and answers even while the store is paused.
 */
@Injectable()
export class TestChatService {
  private readonly sent = new Map<string, number[]>();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly conversations: ConversationsService,
    private readonly turnRunner: TurnRunner,
    private readonly media: CustomerMediaService,
    private readonly scenarios: ScenarioRunner,
    private readonly onboarding: OnboardingService,
    private readonly config: ConfigService,
    private readonly teamQuestions: TeamQuestionsService,
  ) {}

  async send(tenantId: string, input: { text?: string; photoUrl?: string }): Promise<TestChatReply> {
    const text = (input.text ?? '').trim().slice(0, 1000);
    if (!text && !input.photoUrl) throw new BadRequestException('Write a message or attach a photo');
    // Only a photo this store uploaded here: the old console fetched any URL it was given.
    if (input.photoUrl && !input.photoUrl.startsWith(`/uploads/customer-media/${tenantId}/`)) {
      throw new BadRequestException('Upload the photo first');
    }
    await this.checkDailyLimit(tenantId);
    this.throttle(tenantId);

    const customer = await this.conversations.findOrCreateCustomer(tenantId, OWNER_TEST.channel, OWNER_TEST.externalUserId);
    const { conversation } = await this.conversations.findOrCreateConversation(
      tenantId,
      customer.id,
      OWNER_TEST.channel,
      OWNER_TEST.channelAccountId,
    );
    const save = (body: string, attachments: MessageAttachment[] | null) =>
      this.conversations.saveMessage(conversation.id, tenantId, MessageDirection.Inbound, MessageRole.User, body, undefined, null, attachments);
    // Like Instagram, a photo is its own message before the text.
    if (input.photoUrl) await save('', [{ type: 'customer_photo', mediaId: input.photoUrl, url: input.photoUrl }]);
    if (text) await save(text, null);

    const result = await this.turnRunner.run({
      tenantId,
      conversationId: conversation.id,
      mode: 'demo',
      source: 'owner_test',
      ignorePause: true,
    });
    await this.onboarding.markTested(tenantId);
    return replyOf(result);
  }

  /**
   * The owner answers as the team (stage 3f). The agency agent checks with its team silently, so after a question the
   * test chat would go quiet: here the answer is read like a real «/answer» in Telegram (`answerFromTeam`, demo mode,
   * pinned to the test conversation) and the agent's follow-up turn runs as it would on Instagram. Facts the answer
   * kept (a store-wide one is a line in the notes) are removed once that turn is done: a test answer never stays in what
   * the agent knows.
   * `teamReply` is the bot's own reply when nothing went on to the agent (the chat taken, an answer it couldn't place).
   */
  async teamAnswer(
    tenantId: string,
    input: { text?: string },
  ): Promise<TestChatReply & { teamAction: TeamAnswerAction; teamReply?: string }> {
    const text = (input.text ?? '').trim().slice(0, 1000);
    if (!text) throw new BadRequestException("Write the team's answer");
    await this.checkDailyLimit(tenantId);
    this.throttle(tenantId);
    const conversationId = await this.testConversationId(tenantId);
    if (!conversationId) throw new BadRequestException('The test chat has no question to answer');

    const team = await this.teamQuestions.answerFromTeam({ tenantId, text, mode: 'demo', conversationId });
    try {
      const result = team.relayConversationId
        ? await this.turnRunner.run({
            tenantId,
            conversationId: team.relayConversationId,
            mode: 'demo',
            source: 'owner_test',
            ignorePause: true,
          })
        : null;
      if (!result) {
        return { messages: [], handoff: false, status: 'skipped', teamAction: team.action, teamReply: team.reply };
      }
      return { ...replyOf(result), teamAction: team.action };
    } finally {
      // The rows, and a store-wide answer's line in the agency's notes.
      await this.teamQuestions.dropFacts(
        tenantId,
        team.kept.filter((k) => !k.moved).map((k) => k.id),
      );
    }
  }

  /** The owner's test conversation, if there is one. */
  private async testConversationId(tenantId: string): Promise<string | null> {
    const rows: Array<{ id: string }> = await this.dataSource.query(
      `SELECT c.id FROM conversations c JOIN customers cu ON cu.id = c.customer_id
        WHERE c.tenant_id = $1 AND c.channel = $2 AND cu.external_user_id = $3
        ORDER BY c.created_at DESC LIMIT 1`,
      [tenantId, OWNER_TEST.channel, OWNER_TEST.externalUserId],
    );
    return rows[0]?.id ?? null;
  }

  async uploadPhoto(tenantId: string, file: Buffer): Promise<{ url: string }> {
    const stored = await this.media.storeFromBuffer(tenantId, file);
    if (!stored.url) throw new BadRequestException("Couldn't read this image");
    return { url: stored.url };
  }

  /** The conversation so far, for when the owner comes back to the page. */
  async history(tenantId: string): Promise<TestChatMessage[]> {
    const rows: Array<{
      role: string;
      text: string | null;
      attachments: MessageAttachment[] | null;
      raw_payload: { imageUrls?: string[] } | null;
      created_at: Date;
    }> =
      await this.dataSource.query(
        `SELECT m.role, m.text, m.attachments, m.raw_payload, m.created_at FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
           JOIN customers cu ON cu.id = c.customer_id
          WHERE c.tenant_id = $1 AND c.channel = $2 AND cu.external_user_id = $3
          ORDER BY m.created_at, m.id`,
        [tenantId, OWNER_TEST.channel, OWNER_TEST.externalUserId],
      );
    return rows.map((r) => {
      const photos = (r.attachments ?? []).flatMap((a) => (a.url ? [a.url] : []));
      const images = r.role === MessageRole.User ? photos : (r.raw_payload?.imageUrls ?? []);
      return {
        role: r.role === MessageRole.User ? 'customer' : 'bot',
        text: r.text ?? '',
        ...(images.length > 0 && { imageUrls: images }),
        createdAt: new Date(r.created_at).toISOString(),
      };
    });
  }

  /** Start over: the conversation, its draft and test orders, and uploaded photos. */
  async reset(tenantId: string): Promise<void> {
    await this.scenarios.cleanup(tenantId, OWNER_TEST);
  }

  /**
   * Sign-up is free and every test message is a real model call, from the
   * admin or from Claude. Counted from the traces, so the limit holds across
   * processes and restarts (the hourly one below is per process).
   */
  private async checkDailyLimit(tenantId: string): Promise<void> {
    const limit = this.config.get<number>('testChat.dailyLimit') ?? DEFAULT_DAILY_LIMIT;
    if (!(limit > 0)) return;
    const rows: Array<{ n: number }> | undefined = await this.dataSource.query(
      `SELECT count(*)::int AS n FROM conversation_traces
        WHERE tenant_id = $1 AND source = 'owner_test' AND started_at > now() - interval '24 hours'`,
      [tenantId],
    );
    if ((rows?.[0]?.n ?? 0) >= limit) {
      throw new HttpException(
        `The daily limit of ${limit} test messages is reached — try again tomorrow`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private throttle(tenantId: string): void {
    const hourAgo = Date.now() - 60 * 60 * 1000;
    const recent = (this.sent.get(tenantId) ?? []).filter((t) => t > hourAgo);
    if (recent.length >= MAX_MESSAGES_PER_HOUR) {
      throw new HttpException('Too many test messages this hour — try again later', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(Date.now());
    this.sent.set(tenantId, recent);
  }
}

/** What the owner sees of a test turn. */
function replyOf(result: TurnRunResult): TestChatReply {
  return {
    messages: result.messages.map((m) => ({ role: 'bot', text: m.text, ...(m.imageUrls?.length && { imageUrls: m.imageUrls }) })),
    handoff: !!result.handoff,
    status: result.status,
    ...(result.skipReason && { skipReason: result.skipReason }),
    ...(result.silentReason && { silentReason: result.silentReason }),
    ...(result.committed?.teamQuestion && {
      teamQuestion: { number: result.committed.teamQuestion.number, question: result.committed.teamQuestion.question },
    }),
    ...(result.committed?.teamNotice && { teamNotice: { note: result.committed.teamNotice.note } }),
    ...(result.handoff && { handoffReason: result.handoff.reason }),
  };
}
