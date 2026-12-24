import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, IsNull, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { TelegramConnectToken } from './entities/telegram-connect-token.entity';
import { StoreConfig } from '../engine/entities/store-config.entity';
import { withRetry } from '../../common/retry';
import { formatCurrency } from '../../common/format';
import { uploadPath } from '../../common/uploads';
import { readFile } from 'fs/promises';
import { basename } from 'path';
import type { LeadCardParams, LeadUpdateParams } from '../agent/profiles/agency/agency-brief';

/** «Лід написав знову»: a contact whose brief went to the team wrote again. */
export interface LeadWroteAgainParams {
  tenantId: string;
  conversationId: string;
  customerName: string;
  lastMessage: string;
  /** When their brief went to the team, and what it was about. */
  submittedAt: Date | null;
  services: string[];
}

const LEAD_HEADERS: Record<LeadCardParams['kind'], string> = {
  client: '📝 Нова заявка · Клієнт',
  job_seeker: '🧑‍🎨 Нова заявка · Кандидат',
  vendor: '🤝 Пропозиція від підрядника · низький пріоритет',
};

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

export interface HandoffParams {
  tenantId: string;
  customerName: string;
  reason: string;
  conversationId: string;
  lastMessage?: string;
  summary?: string;
}

/** Who tapped a button or wrote a message, as Telegram names them. */
export interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

/** A tap on an inline button, as Telegram sends it. */
export interface TelegramCallbackQuery {
  id: string;
  data?: string;
  from?: TelegramUser;
  message?: { message_id: number; chat: { id: number | string }; text?: string; caption?: string; photo?: unknown[] };
}

/** An inline button: its label and the `callback_data` a tap sends back («<prefix>:…», at most 64 bytes). */
export interface TelegramButton {
  text: string;
  data: string;
}

/** One row of buttons, or several rows. */
export type TelegramButtons = TelegramButton[] | TelegramButton[][];

/** What a tap handler may need beyond the data and the chat: the message the button is under, and who tapped. */
export interface TelegramTap {
  /** Null when the message can't be replied to: it is in a group that became a supergroup, the chat has a new id. */
  messageId: number | null;
  /** The person's first name, else «@username»; null when Telegram didn't say. */
  by: string | null;
  /** The person's Telegram id, to mention them by; null when Telegram didn't say. */
  userId: number | null;
  /** That message's text (or caption) as the chat shows it now; null when Telegram didn't send the message. */
  text: string | null;
}

/**
 * What a tap does to its message:
 * - a string: shown as the tap's toast and appended to the message, whose buttons go;
 * - `{ toast, text, buttons? }`: the toast, and the message rewritten as `text` with these buttons (none: they go);
 * - `{ toast }`: only the toast, the message and its buttons stay;
 * - null: nothing (a tap from a chat it doesn't belong to, a stale button).
 */
export type TapOutcome = string | null | { toast: string; text?: string; buttons?: TelegramButtons };

/** Handles taps whose `callback_data` starts with its prefix («cl:…»). */
export type CallbackHandler = (data: string, chatId: string, tap: TelegramTap) => Promise<TapOutcome>;

/** A question for a store's owner: text, an optional picture we hold, one row of buttons. */
export interface OwnerQuestion {
  text: string;
  /** `/uploads/…`: sent as the message's photo. */
  imagePath?: string | null;
  buttons: TelegramButton[];
}

/** Rows of inline buttons, as the Bot API takes them. */
function inlineKeyboard(buttons: TelegramButtons): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } {
  const rows = (Array.isArray(buttons[0]) ? buttons : [buttons]) as TelegramButton[][];
  return { inline_keyboard: rows.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) };
}

/** How the bot names a person in its own messages: the first name, else the username. */
export function telegramName(user: TelegramUser | undefined): string | null {
  const first = user?.first_name?.trim();
  if (first) return first.slice(0, 40);
  return user?.username ? `@${user.username}` : null;
}

/** A message the bot sent: where, and its id, so a reply to it can be matched later. */
export interface SentTelegramMessage {
  chatId: string;
  messageId: number;
}

/** A message from a chat, as the webhook delivers it (the fields a command or a reply needs). */
export interface TelegramIncomingMessage {
  message_id: number;
  chat?: { id: number | string };
  from?: TelegramUser;
  text?: string;
  reply_to_message?: { message_id: number };
  /** Service messages: this group became the supergroup with that id, or this supergroup was the group with that id. */
  migrate_to_chat_id?: number | string;
  migrate_from_chat_id?: number | string;
}

/** What Telegram sends the bot: a tap on a button, or a message. Other kinds of update are ignored. */
export interface TelegramUpdate {
  callback_query?: TelegramCallbackQuery;
  message?: TelegramIncomingMessage;
}

/** A command a chat sent the bot («/answer …»). */
export interface TelegramCommand {
  /** Without «/» and «@bot», lower case: `answer`. */
  name: string;
  chatId: string;
  /** The command's own message: the bot's answer replies to it. */
  messageId: number;
  /** What follows the command. */
  text: string;
  /** The message it replied to, when it was sent as a reply. */
  replyToMessageId: number | null;
}

/**
 * Handles a command registered with `onCommand`. Returns the bot's answer, sent to the chat as a reply to the command,
 * or null to stay quiet (a chat the command isn't for).
 */
export type CommandHandler = (command: TelegramCommand) => Promise<string | null>;

/** A plain message a chat wrote as a reply to another message (never a command). */
export interface TelegramReply {
  chatId: string;
  /** The reply's own message: the bot's answer replies to it. */
  messageId: number;
  /** The message it replies to: a handler looks it up among the messages it sent. */
  replyToMessageId: number;
  text: string;
  by: string | null;
}

/**
 * Handles a reply registered with `onReply`. Null: the replied-to message isn't this handler's, the next one is asked.
 * Otherwise it is handled, and `answer` (if any) is sent back as a reply.
 */
export type ReplyHandler = (reply: TelegramReply) => Promise<{ answer: string | null } | null>;

/**
 * «/answer так» → `{ name: 'answer', text: 'так' }`; «/answer@DirectMateBot так» too. Null for a plain message, and for
 * a command addressed to another bot («/answer@OtherBot»): in a group the bot may see those.
 */
export function parseCommand(text: string, botUsername: string): { name: string; text: string } | null {
  const match = /^\/([a-z0-9_]{1,32})(?:@([a-z0-9_]{3,64}))?(?=\s|$)([\s\S]*)$/i.exec(text);
  if (!match) return null;
  const addressedTo = match[2]?.toLowerCase();
  if (addressedTo && addressedTo !== botUsername.replace(/^@/, '').toLowerCase()) return null;
  return { name: match[1].toLowerCase(), text: match[3].trim() };
}

/** The bot's answer to «/start» with a code that is unknown, used, or past its ten minutes. */
const START_CODE_INVALID =
  '⚠️ Код підключення недійсний або минули його 10 хвилин. Візьміть нове посилання на сторінці «Підключення».';

/** The bot's answer when a command's handler fails. */
const COMMAND_FAILED = '⚠️ Не вдалося виконати команду. Нічого не змінено, спробуйте ще раз за хвилину.';

export interface NewOrderParams {
  tenantId: string;
  orderId: string;
  items: Array<{ title: string; color: string | null; size: string | null; qty: number; unitPrice: number | null }>;
  totalAmount: number;
  currency: string;
  /** What the customer gave for delivery (`checkout_customer_info`); null when nothing was saved. */
  delivery: {
    fullName: string | null;
    phone: string | null;
    city: string | null;
    branch: string | null;
    paymentMethod: string | null;
    comment: string | null;
  } | null;
  /** Instagram name or username, when the customer gave no name for delivery. */
  customerName: string;
}

const PAYMENT_METHODS: Record<string, string> = {
  cod: 'Накладений платіж',
  prepay: 'Передоплата на картку',
};

/** The order number the admin shows («ID: fe4fb7c7…»), so a manager can find it there. */
export function orderNumber(orderId: string): string {
  return orderId.slice(0, 8);
}

/** `result.message_id` from a Bot API answer, or null when it can't be read. */
function messageIdOf(raw: string): number | null {
  try {
    const id = (JSON.parse(raw) as { result?: { message_id?: unknown } })?.result?.message_id;
    return typeof id === 'number' ? id : null;
  } catch {
    return null;
  }
}

/** The new id a refused call names when its group became a supergroup; null for any other refusal. */
function movedToOf(raw: string): string | null {
  try {
    const id = (JSON.parse(raw) as { parameters?: { migrate_to_chat_id?: unknown } })?.parameters?.migrate_to_chat_id;
    return typeof id === 'number' || typeof id === 'string' ? String(id) : null;
  } catch {
    return null;
  }
}

/** The same message for another chat, no longer a reply. */
function inChat(body: Record<string, unknown> | FormData, chatId: string): Record<string, unknown> | FormData {
  if (body instanceof FormData) {
    body.set('chat_id', chatId);
    return body;
  }
  const { reply_parameters: _dropped, ...rest } = body;
  return { ...rest, chat_id: chatId };
}

@Injectable()
export class TelegramService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TelegramService.name);
  private readonly callbackHandlers = new Map<string, CallbackHandler>();
  private readonly commandHandlers = new Map<string, CommandHandler>();
  private readonly replyHandlers: ReplyHandler[] = [];
  /** The commands Telegram suggests as one types «/», with what each does. */
  private readonly commandMenu = new Map<string, string>();

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(TelegramConnectToken)
    private readonly connectTokenRepo: Repository<TelegramConnectToken>,
    @InjectRepository(StoreConfig)
    private readonly storeConfigRepo: Repository<StoreConfig>,
  ) {}

  /**
   * A one-time code that connects a chat to the store, as two links: `deepLink` opens a private chat with the bot,
   * `groupLink` has Telegram ask which group to add it to. The code is the same, so the first link used takes it.
   */
  async generateConnectToken(tenantId: string): Promise<{ token: string; deepLink: string; groupLink: string }> {
    const token = crypto.randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    const entity = this.connectTokenRepo.create({
      tenantId,
      token,
      expiresAt,
    });
    await this.connectTokenRepo.save(entity);

    const bot = `https://t.me/${this.botUsername()}`;

    return { token, deepLink: `${bot}?start=${token}`, groupLink: `${bot}?startgroup=${token}` };
  }

  /** «/start <code>» from a private chat or a group: connects the chat to the code's store, and says so there. */
  async handleStart(token: string, chatId: string): Promise<boolean> {
    const connectToken = await this.connectTokenRepo.findOne({
      where: {
        token,
        usedAt: IsNull(),
        expiresAt: MoreThan(new Date()),
      },
    });

    if (!connectToken) {
      await this.sendMessage(chatId, START_CODE_INVALID);
      return false;
    }

    // Mark token as used
    connectToken.usedAt = new Date();
    await this.connectTokenRepo.save(connectToken);

    // Update store_configs handoff_config with telegramChatId
    const storeConfig = await this.storeConfigRepo.findOne({
      where: { tenantId: connectToken.tenantId },
    });

    if (storeConfig) {
      const existing = (storeConfig.handoffConfig as any)?.telegramChatIds ?? [];
      // Also migrate legacy single telegramChatId
      const legacyChatId = (storeConfig.handoffConfig as any)?.telegramChatId;
      const allIds = new Set<string>([...existing, ...(legacyChatId ? [legacyChatId] : []), String(chatId)]);
      const handoffConfig = { ...storeConfig.handoffConfig, telegramChatIds: [...allIds], telegramChatId: undefined };
      delete handoffConfig.telegramChatId;
      await this.storeConfigRepo.update(storeConfig.id, {
        handoffConfig: handoffConfig as any,
      });
    } else {
      const newConfig = this.storeConfigRepo.create({
        tenantId: connectToken.tenantId,
        handoffConfig: { telegramChatIds: [String(chatId)] } as any,
      });
      await this.storeConfigRepo.save(newConfig);
    }

    // Named, since one group may serve several stores.
    const [tenant]: Array<{ name: string }> = await this.storeConfigRepo.manager.query(`SELECT name FROM tenants WHERE id = $1`, [
      connectToken.tenantId,
    ]);
    await this.sendMessage(
      chatId,
      `✅ Telegram підключено${tenant?.name ? ` до «${tenant.name}»` : ''}. Сюди надходитимуть сповіщення AI-агента.`,
    );

    return true;
  }

  async getConnectionStatus(tenantId: string): Promise<{ connected: boolean; chatIds: string[] }> {
    const storeConfig = await this.storeConfigRepo.findOne({
      where: { tenantId },
    });

    const config = storeConfig?.handoffConfig as any;
    const chatIds: string[] = config?.telegramChatIds ?? (config?.telegramChatId ? [config.telegramChatId] : []);
    return {
      connected: chatIds.length > 0,
      chatIds,
    };
  }

  async removeChatId(tenantId: string, chatId: string): Promise<void> {
    const storeConfig = await this.storeConfigRepo.findOne({ where: { tenantId } });
    if (!storeConfig) return;

    const config = storeConfig.handoffConfig as any;
    const chatIds: string[] = config?.telegramChatIds ?? [];
    const filtered = chatIds.filter((id: string) => id !== chatId);

    await this.storeConfigRepo.update(storeConfig.id, {
      handoffConfig: { ...config, telegramChatIds: filtered, telegramChatId: undefined } as any,
    });
    // Hybrid mode shows every reply to the team in Telegram first: with no chat left nobody could approve one, so
    // the store is paused (its mode kept for when a chat is connected again).
    if (filtered.length === 0) {
      await this.storeConfigRepo.manager.query(
        `UPDATE store_configs SET operating_mode = 'paused', stopped_from_mode = 'hybrid', updated_at = now()
          WHERE tenant_id = $1 AND operating_mode = 'hybrid'`,
        [tenantId],
      );
    }
  }

  /** A message to the founder's chat (`PLATFORM_TELEGRAM_CHAT_ID`); does nothing when unset, never throws. Whether it went out. */
  async notifyPlatform(text: string): Promise<boolean> {
    const chatId = this.config.get<string>('telegram.platformChatId');
    if (!chatId) return false;
    return (await this.sendMessage(chatId, text)) !== null;
  }

  /** Send once; never throws (logs the failure). The sent message's id, or null when nothing went out. */
  async sendMessage(chatId: string, text: string, parseMode?: 'HTML'): Promise<number | null> {
    try {
      return (await this.post(chatId, text, parseMode))?.messageId ?? null;
    } catch (err) {
      this.logger.error(`Telegram sendMessage failed: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Throws on failure, so `withRetry` can retry it. Returns the sent message (null without a bot token, or when
   * the answer can't be read), with the chat it really went to: a group may have moved. Without buttons or a reply the body is the plain message it always was.
   */
  private async post(
    chatId: string,
    text: string,
    parseMode?: 'HTML',
    buttons?: TelegramButtons,
    replyTo?: number,
  ): Promise<SentTelegramMessage | null> {
    const body: Record<string, unknown> & { chat_id: string } = { chat_id: chatId, text };
    if (parseMode) body.parse_mode = parseMode;
    if (buttons?.length) body.reply_markup = inlineKeyboard(buttons);
    // A reply whose message is gone is still sent, as a plain message.
    if (replyTo != null) body.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
    return this.send(body);
  }

  /** One `sendMessage` call. Throws on failure; the sent message as `post` says. */
  private async send(body: Record<string, unknown> & { chat_id: string }): Promise<SentTelegramMessage | null> {
    const { raw, chatId } = await this.request('sendMessage', body);
    const messageId = raw === null ? null : messageIdOf(raw);
    return messageId == null ? null : { chatId: chatId ?? body.chat_id, messageId };
  }

  /**
   * One Bot API call: its answer, and the chat it went to. Throws «<status> — <answer>» on failure; `raw` is null
   * without a bot token. A group that became a supergroup refuses with its new id: the move is recorded, and a message
   * being sent goes there instead (without its reply, whose message stayed in the old chat). An edit isn't repeated:
   * the message it is for isn't in the new chat.
   */
  private async request(
    method: string,
    body: Record<string, unknown> | FormData,
  ): Promise<{ raw: string | null; chatId: string | null }> {
    const botToken = this.config.get<string>('telegram.botToken');
    if (!botToken) {
      this.logger.warn(`Telegram bot token not configured — skipping ${method}`);
      return { raw: null, chatId: null };
    }
    const attempt = (payload: Record<string, unknown> | FormData) =>
      fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
        method: 'POST',
        ...(payload instanceof FormData
          ? { body: payload }
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
      });
    const target = body instanceof FormData ? body.get('chat_id') : body.chat_id;
    const chatId = target == null ? null : String(target);

    const res = await attempt(body);
    if (res.ok) return { raw: await res.text().catch(() => ''), chatId };
    const refusal = await res.text();
    const movedTo = movedToOf(refusal);
    if (movedTo && chatId) {
      await this.chatMoved(chatId, movedTo).catch((err) =>
        this.logger.error(`Recording that chat ${chatId} moved failed: ${(err as Error).message}`),
      );
      if (method.startsWith('send')) {
        const again = await attempt(inChat(body, movedTo));
        if (again.ok) return { raw: await again.text().catch(() => ''), chatId: movedTo };
        throw new Error(`${again.status} — ${await again.text()}`);
      }
    }
    throw new Error(`${res.status} — ${refusal}`);
  }

  /**
   * A group became a supergroup, with a new chat id. In one transaction: the move is recorded, every store connected to
   * the old id is connected to the new one, and drafts still waiting for the team forget their card in the old chat; one
   * left with no card is posted again by the drafts' 10-minute check. A move already recorded changes nothing: we hear of
   * it from both chats, and from any send that was refused.
   */
  async chatMoved(from: string, to: string): Promise<void> {
    if (from === to) return;
    const recorded = await this.storeConfigRepo.manager.transaction(async (m) => {
      const [first]: Array<{ from_chat_id: string }> = await m.query(
        `INSERT INTO telegram_chat_moves (from_chat_id, to_chat_id) VALUES ($1, $2)
         ON CONFLICT (from_chat_id) DO NOTHING RETURNING from_chat_id`,
        [from, to],
      );
      if (!first) return false;
      await m.query(
        `UPDATE store_configs
            SET handoff_config = jsonb_set(handoff_config, '{telegramChatIds}',
                  (SELECT jsonb_agg(DISTINCT CASE WHEN chat = $1::text THEN $2::text ELSE chat END)
                     FROM jsonb_array_elements_text(handoff_config -> 'telegramChatIds') chat)),
                updated_at = now()
          WHERE (handoff_config -> 'telegramChatIds') @> jsonb_build_array($1::text)`,
        [from, to],
      );
      await m.query(
        `UPDATE store_configs SET handoff_config = jsonb_set(handoff_config, '{telegramChatId}', to_jsonb($2::text)), updated_at = now()
          WHERE handoff_config ->> 'telegramChatId' = $1::text`,
        [from, to],
      );
      await m.query(
        `UPDATE reply_drafts
            SET telegram_messages = (SELECT COALESCE(jsonb_agg(card), '[]'::jsonb)
                                       FROM jsonb_array_elements(telegram_messages) card WHERE card ->> 'chatId' <> $1::text)
          WHERE status = 'pending' AND telegram_messages @> jsonb_build_array(jsonb_build_object('chatId', $1::text))`,
        [from],
      );
      return true;
    });
    if (recorded) this.logger.log(`Telegram group ${from} became a supergroup: ${to}`);
  }

  /** The chat's id now: a group's updates may still come under the id it had before it became a supergroup. */
  private async currentChat(chatId: string): Promise<string> {
    // Only a group can move, and only groups have negative ids.
    if (!chatId.startsWith('-')) return chatId;
    const [move]: Array<{ to_chat_id: string }> = await this.storeConfigRepo.manager.query(
      `SELECT to_chat_id FROM telegram_chat_moves WHERE from_chat_id = $1`,
      [chatId],
    );
    return move?.to_chat_id ?? chatId;
  }

  /** A bot token is configured: messages can go out at all. */
  configured(): boolean {
    return !!this.config.get<string>('telegram.botToken');
  }

  /**
   * Plain text to every chat the store connected, each retried on its own (as `sendToAll`), returning the messages
   * that went out, so a reply to one can be matched later. `buttons`: under the message, their taps answered by an
   * `onCallback` handler. Never throws.
   */
  async postToTenant(tenantId: string, text: string, buttons?: TelegramButtons): Promise<SentTelegramMessage[]> {
    const chatIds = await this.getChatIds(tenantId);
    const sent: SentTelegramMessage[] = [];
    await Promise.all(
      chatIds.map(async (chatId) => {
        try {
          const message = await withRetry(() => this.post(chatId, text, undefined, buttons), {
            label: `telegram-${chatId}`,
            maxAttempts: 3,
            baseDelayMs: 1000,
          });
          if (message) sent.push(message);
        } catch (err) {
          this.logger.error(`Telegram message to ${chatId} failed after retries: ${(err as Error).message}`);
        }
      }),
    );
    return sent;
  }

  /** Plain text as a reply to each of these messages, in its own chat. Returns the replies that went out. Never throws. */
  async replyIn(messages: SentTelegramMessage[], text: string, buttons?: TelegramButtons): Promise<SentTelegramMessage[]> {
    const sent: SentTelegramMessage[] = [];
    for (const message of messages) {
      try {
        const reply = await this.post(message.chatId, text, undefined, buttons, message.messageId);
        if (reply) sent.push(reply);
      } catch (err) {
        this.logger.error(`Telegram reply in ${message.chatId} failed: ${(err as Error).message}`);
      }
    }
    return sent;
  }

  /**
   * A question under a message, which opens the reply box of the person it is for: their next message replies to it.
   * `person`: whom the text names; in a group the box opens for them alone (Telegram picks them by the mention).
   * Without one it opens for everyone in the chat. Returns the question, or null when it didn't go out. Never throws.
   */
  async askInReply(
    message: SentTelegramMessage,
    question: { text: string; hint: string },
    person: { id: number; name: string } | null,
  ): Promise<SentTelegramMessage | null> {
    const at = person ? question.text.indexOf(person.name) : -1;
    const mention = person && at >= 0 ? { type: 'text_mention', offset: at, length: person.name.length, user: { id: person.id } } : null;
    try {
      return await this.send({
        chat_id: message.chatId,
        text: question.text,
        ...(mention && { entities: [mention] }),
        reply_markup: { force_reply: true, input_field_placeholder: question.hint, ...(mention && { selective: true }) },
        reply_parameters: { message_id: message.messageId, allow_sending_without_reply: true },
      });
    } catch (err) {
      this.logger.error(`Telegram question in ${message.chatId} failed: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Rewrite messages the bot sent (the same text in each chat), with these buttons or none. A message that is gone, or
   * already reads the same, is skipped. Never throws.
   */
  async editMessages(messages: SentTelegramMessage[], text: string, buttons?: TelegramButtons): Promise<void> {
    await Promise.all(
      messages.map((message) =>
        this.call('editMessageText', {
          chat_id: message.chatId,
          message_id: message.messageId,
          text: text.slice(0, 4096),
          ...(buttons?.length && { reply_markup: inlineKeyboard(buttons) }),
        }).catch((err) => this.logger.warn(`Editing a message in ${message.chatId} failed: ${(err as Error).message}`)),
      ),
    );
  }

  /** Every store whose Telegram chats include this one, with its agent profile. */
  async tenantsOfChat(chatId: string): Promise<Array<{ tenantId: string; agentProfile: string }>> {
    const rows: Array<{ tenant_id: string; agent_profile: string | null }> = await this.storeConfigRepo.manager.query(
      `SELECT tenant_id, agent_profile FROM store_configs
        WHERE (handoff_config -> 'telegramChatIds') @> jsonb_build_array($1::text) OR handoff_config ->> 'telegramChatId' = $1::text`,
      [chatId],
    );
    return rows.map((r) => ({ tenantId: r.tenant_id, agentProfile: r.agent_profile ?? 'shop' }));
  }

  /**
   * Another module answers a command: «/<name> …» (or «/<name>@<bot> …») sent in any chat. Registered at startup
   * (onModuleInit), like `onCallback`; the handler decides whether the chat may use it. With a `description` the
   * command is in the bot's menu.
   */
  onCommand(name: string, handler: CommandHandler, description?: string): void {
    this.commandHandlers.set(name.toLowerCase(), handler);
    if (description) this.commandMenu.set(name.toLowerCase(), description);
  }

  /** The bot's menu, registered once at startup, never by the CLI scripts (they turn the flag off). */
  onApplicationBootstrap(): void {
    if (!this.config.get<boolean>('teamQuestions.workerEnabled')) return;
    void this.setCommands([...this.commandMenu].map(([command, description]) => ({ command, description }))).catch(() => undefined);
  }

  /**
   * Another module reads plain replies to the messages it sent (the team's words on a drafted reply). Registered at
   * startup. Only a message written as a reply reaches a handler; anything else a chat says is never read.
   */
  onReply(handler: ReplyHandler): void {
    this.replyHandlers.push(handler);
  }

  /**
   * A plain message from the webhook that replies to another message. The first handler that knows the replied-to
   * message takes it; its answer, if any, goes back as a reply. True when one did.
   */
  async handleReply(message: TelegramIncomingMessage): Promise<boolean> {
    const replyTo = message.reply_to_message?.message_id;
    if (typeof message.text !== 'string' || !message.text.trim() || message.chat?.id == null || replyTo == null) return false;
    const chatId = await this.currentChat(String(message.chat.id));
    const reply: TelegramReply = {
      chatId,
      messageId: message.message_id,
      replyToMessageId: replyTo,
      text: message.text.trim(),
      by: telegramName(message.from),
    };
    for (const handler of this.replyHandlers) {
      const outcome = await handler(reply).catch((err) => {
        this.logger.error(`Telegram reply handler failed in ${chatId}: ${(err as Error).message}`);
        return { answer: COMMAND_FAILED };
      });
      if (!outcome) continue;
      if (outcome.answer) {
        await this.post(chatId, outcome.answer.slice(0, 4096), undefined, undefined, message.message_id).catch((err) =>
          this.logger.warn(`Answering a reply in ${chatId} failed: ${(err as Error).message}`),
        );
      }
      return true;
    }
    return false;
  }

  /** One update from Telegram, routed to whoever handles it. The webhook's only entry point. */
  async handleUpdate(update: TelegramUpdate | undefined): Promise<void> {
    // A tap on an inline button (an owner answering «У сторіс саме цей товар?»).
    if (update?.callback_query) {
      await this.handleCallback(update.callback_query);
      return;
    }
    const message = update?.message;
    // A group became a supergroup: said in the old chat and in the new one.
    if (message?.chat?.id != null && message.migrate_to_chat_id != null) {
      await this.chatMoved(String(message.chat.id), String(message.migrate_to_chat_id));
      return;
    }
    if (message?.chat?.id != null && message.migrate_from_chat_id != null) {
      await this.chatMoved(String(message.migrate_from_chat_id), String(message.chat.id));
      return;
    }
    if (typeof message?.text !== 'string') return;
    if (message.text.startsWith('/')) {
      // «/start <code>» from a private chat; a group sends it as «/start@DirectMateBot <code>».
      const start = parseCommand(message.text, this.botUsername());
      if (start?.name === 'start') {
        if (start.text && message.chat?.id != null) await this.handleStart(start.text, String(message.chat.id));
        return;
      }
      // A command another module registered (`onCommand`): the team's «/answer …» to the AI agent's question.
      await this.handleCommand(message);
    } else if (message.reply_to_message) {
      // A plain reply to a message, for the module that sent it (`onReply`): the team's words on a drafted reply.
      // Plain talk that replies to nothing is never read.
      await this.handleReply(message);
    }
  }

  private botUsername(): string {
    return this.config.get<string>('telegram.botUsername') ?? 'DirectMateBot';
  }

  /**
   * A chat message from the webhook. A registered command goes to its handler, whose answer is sent back as a reply to
   * the command. True when a registered command was handled; anything else (plain talk, another bot's command, a
   * command nobody registered) is left alone.
   */
  async handleCommand(message: TelegramIncomingMessage): Promise<boolean> {
    if (typeof message.text !== 'string' || message.chat?.id == null) return false;
    const parsed = parseCommand(message.text, this.botUsername());
    const handler = parsed ? this.commandHandlers.get(parsed.name) : undefined;
    if (!parsed || !handler) return false;
    const chatId = await this.currentChat(String(message.chat.id));
    const answer = await handler({
      name: parsed.name,
      chatId,
      messageId: message.message_id,
      text: parsed.text,
      replyToMessageId: message.reply_to_message?.message_id ?? null,
    }).catch((err) => {
      this.logger.error(`Telegram command /${parsed.name} from ${chatId} failed: ${(err as Error).message}`);
      return COMMAND_FAILED;
    });
    if (answer) {
      await this.post(chatId, answer.slice(0, 4096), undefined, undefined, message.message_id).catch((err) =>
        this.logger.warn(`Answering /${parsed.name} in ${chatId} failed: ${(err as Error).message}`),
      );
    }
    return true;
  }

  /**
   * The bot's command menu, so Telegram suggests the commands as one types «/»: for private chats and for every group.
   * Never throws; does nothing without a bot token.
   */
  async setCommands(commands: Array<{ command: string; description: string }>): Promise<void> {
    if (!this.configured() || commands.length === 0) return;
    for (const scope of [{ type: 'default' }, { type: 'all_group_chats' }]) {
      await this.call('setMyCommands', { commands, scope }).catch((err) =>
        this.logger.warn(`Registering the bot's commands (${scope.type}) failed: ${(err as Error).message}`),
      );
    }
  }

  /**
   * Another module answers taps on its buttons: `callback_data` «<prefix>:…».
   * Registered at startup (onModuleInit), so this module imports nothing of
   * theirs.
   */
  onCallback(prefix: string, handler: CallbackHandler): void {
    this.callbackHandlers.set(prefix, handler);
  }

  /**
   * A button tap from the webhook: the handler decides (`TapOutcome`). A plain line is appended to the message, whose
   * buttons go; a handler may instead rewrite the message, or answer with the toast alone.
   */
  async handleCallback(query: TelegramCallbackQuery): Promise<void> {
    const data = query.data ?? '';
    const chatId = query.message ? String(query.message.chat.id) : null;
    const handler = this.callbackHandlers.get(data.split(':')[0]);
    let outcome: TapOutcome = null;
    if (handler && chatId) {
      const current = await this.currentChat(chatId);
      const tap: TelegramTap = {
        messageId: current === chatId ? (query.message?.message_id ?? null) : null,
        by: telegramName(query.from),
        userId: query.from?.id ?? null,
        text: query.message?.text ?? query.message?.caption ?? null,
      };
      outcome = await handler(data, current, tap).catch((err) => {
        this.logger.error(`Telegram callback ${data} failed: ${(err as Error).message}`);
        return null;
      });
    }
    const toast = typeof outcome === 'string' ? outcome : (outcome?.toast ?? null);
    await this.call('answerCallbackQuery', { callback_query_id: query.id, ...(toast && { text: toast.slice(0, 190) }) }).catch(
      (err) => this.logger.warn(`answerCallbackQuery failed: ${(err as Error).message}`),
    );
    if (!outcome || !query.message || !chatId) return;
    if (typeof outcome !== 'string') {
      if (outcome.text !== undefined) {
        await this.editMessages([{ chatId, messageId: query.message.message_id }], outcome.text, outcome.buttons);
      }
      return;
    }
    const before = query.message.caption ?? query.message.text ?? '';
    const text = `${before}\n\n${outcome}`;
    // Editing without reply_markup removes the buttons.
    await this.call(query.message.photo ? 'editMessageCaption' : 'editMessageText', {
      chat_id: chatId,
      message_id: query.message.message_id,
      ...(query.message.photo ? { caption: text.slice(0, 1024) } : { text: text.slice(0, 4096) }),
    }).catch((err) => this.logger.warn(`Editing the answered question failed: ${(err as Error).message}`));
  }

  /**
   * A question with buttons to every chat the store connected. A picture we
   * hold goes as the photo, else the text alone. Never throws. Returns how many
   * chats got it.
   */
  async askTenant(tenantId: string, question: OwnerQuestion): Promise<number> {
    const chatIds = await this.chatIdsFor(tenantId);
    const keyboard = inlineKeyboard(question.buttons);
    const file = question.imagePath ? uploadPath(question.imagePath) : null;
    const photo = file ? await readFile(file).catch(() => null) : null;
    let sent = 0;
    for (const chatId of chatIds) {
      try {
        if (photo && file) {
          const form = new FormData();
          form.append('chat_id', chatId);
          form.append('caption', question.text.slice(0, 1024));
          form.append('reply_markup', JSON.stringify(keyboard));
          form.append('photo', new Blob([new Uint8Array(photo)]), basename(file));
          await this.call('sendPhoto', form);
        } else {
          await this.call('sendMessage', { chat_id: chatId, text: question.text, reply_markup: keyboard });
        }
        sent++;
      } catch (err) {
        this.logger.error(`Telegram question to ${chatId} failed: ${(err as Error).message}`);
      }
    }
    return sent;
  }

  /** One Bot API call whose answer isn't needed; throws on failure. Without a bot token it does nothing. */
  private async call(method: string, body: Record<string, unknown> | FormData): Promise<void> {
    await this.request(method, body).catch((err) => {
      throw new Error(`${method}: ${(err as Error).message}`);
    });
  }

  /** The chats a store connected (handoff notices, orders, questions). */
  async chatIdsFor(tenantId: string): Promise<string[]> {
    return this.getChatIds(tenantId);
  }

  private async getChatIds(tenantId: string): Promise<string[]> {
    const storeConfig = await this.storeConfigRepo.findOne({ where: { tenantId } });
    const config = storeConfig?.handoffConfig as any;
    return config?.telegramChatIds ?? (config?.telegramChatId ? [config.telegramChatId] : []);
  }

  async sendToTenant(tenantId: string, message: string): Promise<void> {
    return this.sendToAll(tenantId, message);
  }

  /**
   * Each chat is retried on its own, so a retry never sends a second copy to
   * a chat that already got it. Never throws: a notification must not fail
   * the turn that triggered it. `buttons`: one row under the message, whose
   * taps an `onCallback` handler answers.
   */
  private async sendToAll(tenantId: string, message: string, buttons?: TelegramButtons): Promise<void> {
    const chatIds = await this.getChatIds(tenantId);
    await Promise.all(
      chatIds.map((id) =>
        withRetry(() => this.post(id, message, undefined, buttons), { label: `telegram-${id}`, maxAttempts: 3, baseDelayMs: 1000 }).catch(
          (err) => this.logger.error(`Telegram notification to ${id} failed after retries: ${(err as Error).message}`),
        ),
      ),
    );
  }

  /** `HandoffNoticesService` sends it. `at`: when the handoff was, for one sent late. Whether a chat got it. */
  async notifyHandoff(params: HandoffParams, at: Date = new Date()): Promise<boolean> {
    const dateStr = at.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const timeStr = at.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });

    const adminBase = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    const said = params.lastMessage?.trim();
    const message = [
      '🔔 Нове звернення',
      '',
      `👤 ${params.customerName}`,
      `🕐 ${dateStr} ${timeStr}`,
      `⚠️ ${this.humanReadableReason(params.reason)}`,
      // The customer's own words, so the manager doesn't depend on the AI's
      // reading of them: a customer can steer what the summary says.
      ...(said ? ['', `💬 Клієнт: «${said.length > 300 ? `${said.slice(0, 300)}…` : said}»`] : []),
      ...(params.summary ? ['', `🤖 Підсумок від AI: ${params.summary}`] : []),
      ...(adminBase ? ['', `${adminBase}/conversations/${params.conversationId}`] : []),
    ].join('\n');

    return (await this.postToTenant(params.tenantId, message)).length > 0;
  }

  async notifyNewOrder(params: NewOrderParams): Promise<void> {
    await this.sendToAll(params.tenantId, this.newOrderMessage(params));
  }

  /**
   * The agency team's card for a submitted lead brief (`LeadCardsService`, live only), with «Не лід — не відповідати»
   * under it for a profile whose engagement the team corrects (`EngagementService`). The messages that went out.
   */
  async notifyLead(params: LeadCardParams, buttons?: TelegramButton[], opts: { lateSince?: string } = {}): Promise<SentTelegramMessage[]> {
    return this.postToTenant(params.tenantId, this.leadCardMessage(params, opts), buttons ? [buttons] : undefined);
  }

  /**
   * What a lead added, edited into their card (`card`: where it went), with a one-line reply under it so the chat
   * pings and the tap leads to the card. `cardText`: the whole card again, as `leadCardMessage` writes it. False when
   * no card could be edited (deleted, or its chat disconnected) or no reply went out: the caller sends the addition on
   * its own.
   */
  async updateLeadCard(
    card: SentTelegramMessage[],
    cardText: string,
    buttons: TelegramButton[] | undefined,
    update: LeadUpdateParams,
  ): Promise<boolean> {
    const edited: SentTelegramMessage[] = [];
    await Promise.all(
      card.map(async (message) => {
        try {
          await this.call('editMessageText', {
            chat_id: message.chatId,
            message_id: message.messageId,
            text: cardText.slice(0, 4096),
            ...(buttons?.length && { reply_markup: inlineKeyboard([buttons]) }),
          });
          edited.push(message);
        } catch (err) {
          // The same text twice in a minute: the card is there and current.
          if (/not modified/i.test((err as Error).message)) edited.push(message);
          else this.logger.warn(`Editing the lead card in ${message.chatId} failed: ${(err as Error).message}`);
        }
      }),
    );
    // Only under a card that is there: «Картка вище оновлена» with no card above would mislead.
    if (edited.length === 0) return false;
    const replies = await this.replyIn(edited, this.leadAddedLine(update));
    return replies.length > 0;
  }

  /** «✏️ Контакт доповнив заявку: Місто, Telegram. Картка вище оновлена.» Under the edited card. */
  leadAddedLine(update: LeadUpdateParams): string {
    const fields = [
      ...(update.services.length > 0 ? ['послуги'] : []),
      ...update.answers.map((a) => a.label),
      ...(update.telegram ? ['Telegram'] : []),
      ...(update.phone ? ['телефон'] : []),
      ...(update.preferredCallTime ? ['час для дзвінка'] : []),
    ];
    return fields.length > 0
      ? `✏️ Контакт доповнив заявку: ${cut(fields.join(', '), 300)}. Картка вище оновлена.`
      : '✏️ Контакт доповнив заявку. Картка вище оновлена.';
  }

  /**
   * Plain text (no parse mode): the answers, contact and summary are the contact's words or the agent's reading of
   * them. In demo mode the runner returns this text instead of sending it. `lateSince`: when the brief was submitted,
   * for a card that couldn't be sent then.
   */
  leadCardMessage(params: LeadCardParams, opts: { updatedAt?: string; lateSince?: string } = {}): string {
    const adminBase = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    const contact = [
      params.contact.telegram && `✈️ Telegram: ${params.contact.telegram}`,
      params.contact.phone && `📞 ${params.contact.phone}`,
      !params.contact.telegram && !params.contact.phone && params.contact.instagramOk && "💬 Зв'язок: тут, в Instagram",
    ].filter((line): line is string => !!line);
    return [
      ...(opts.updatedAt ? [`✏️ Оновлено о ${opts.updatedAt}`] : []),
      ...(opts.lateSince ? [`⏰ Надіслано із запізненням: заявка від ${opts.lateSince}`] : []),
      LEAD_HEADERS[params.kind],
      `👤 ${[params.contact.name, params.customerName].filter(Boolean).join(' · ')}`,
      ...(params.services.length > 0 ? [`🎯 ${params.services.join(', ')}`] : []),
      ...(params.referral ? ['🔁 Рекомендація: їх порадили або це інша агенція'] : []),
      ...(params.answers.length > 0 ? ['', 'Що відомо:', ...params.answers.map((a) => `• ${a.label}: ${cut(a.value, 200)}`)] : []),
      ...(params.missing.length > 0 ? [`Не з'ясували: ${params.missing.join(', ').toLowerCase()}`] : []),
      ...(contact.length > 0 || params.preferredCallTime ? [''] : []),
      ...contact,
      ...(params.preferredCallTime ? [`🗓 Зручний час для дзвінка: ${cut(params.preferredCallTime, 120)}`] : []),
      ...(params.summary ? ['', `🤖 Підсумок від AI-агента: ${cut(params.summary, 500)}`] : []),
      ...(adminBase ? ['', `${adminBase}/conversations/${params.conversationId}`] : []),
    ].join('\n');
  }

  /** «➕ Доповнення до заявки»: what a lead added after their brief went to the team. Live only. Whether a chat got it. */
  async notifyLeadUpdate(params: LeadUpdateParams): Promise<boolean> {
    return (await this.postToTenant(params.tenantId, this.leadUpdateMessage(params))).length > 0;
  }

  /** Plain text, like the card: the answers are the contact's words. In demo mode the runner returns it instead. */
  leadUpdateMessage(params: LeadUpdateParams): string {
    const adminBase = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    return [
      '➕ Доповнення до заявки',
      `👤 ${params.customerName}`,
      ...(params.services.length > 0 ? [`🎯 ${params.services.join(', ')}`] : []),
      ...params.answers.map((a) => `• ${a.label}: ${cut(a.value, 200)}`),
      ...(params.telegram ? [`✈️ Telegram: ${params.telegram}`] : []),
      ...(params.phone ? [`📞 ${params.phone}`] : []),
      ...(params.preferredCallTime ? [`🗓 Зручний час для дзвінка: ${cut(params.preferredCallTime, 120)}`] : []),
      ...(adminBase ? ['', `${adminBase}/conversations/${params.conversationId}`] : []),
    ].join('\n');
  }

  /**
   * «Лід написав знову», once per conversation. Live only. `card`: their brief's card, which it answers, so the lead's
   * story stays in one thread; on its own when there is none, or the reply reached no chat.
   */
  async notifyLeadWroteAgain(params: LeadWroteAgainParams, card: SentTelegramMessage[] = []): Promise<void> {
    const text = this.leadWroteAgainMessage(params);
    if (card.length > 0 && (await this.replyIn(card, text)).length > 0) return;
    await this.sendToAll(params.tenantId, text);
  }

  leadWroteAgainMessage(params: LeadWroteAgainParams): string {
    const adminBase = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    const when = params.submittedAt
      ? params.submittedAt.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' })
      : null;
    const said = params.lastMessage.trim();
    return [
      '🔁 Лід написав знову',
      `👤 ${params.customerName}`,
      ...(said ? [`💬 «${cut(said, 300)}»`] : []),
      ...(when ? [`Заявка від ${when}${params.services.length > 0 ? `: ${params.services.join(', ')}` : ''}`] : []),
      ...(adminBase ? ['', `${adminBase}/conversations/${params.conversationId}`] : []),
    ].join('\n');
  }

  /** Plain text (no parse mode): names, addresses and comments are the customer's own words. */
  newOrderMessage(params: NewOrderParams): string {
    const currency = formatCurrency(params.currency);
    const money = (amount: number) => `${amount} ${currency}`;
    const items = params.items.map((item) => {
      const variant = [item.color, item.size].filter(Boolean).join(', ');
      const qty = item.qty > 1 ? ` × ${item.qty}` : '';
      const price = item.unitPrice != null ? ` — ${money(item.unitPrice * item.qty)}` : '';
      return `🛍 ${item.title}${variant ? ` (${variant})` : ''}${qty}${price}`;
    });
    const d = params.delivery;
    const place = [d?.city, d?.branch && `Нова Пошта: ${d.branch}`].filter(Boolean).join(', ');
    const payment = d?.paymentMethod ? (PAYMENT_METHODS[d.paymentMethod] ?? d.paymentMethod) : null;
    const comment = d?.comment?.trim();
    const adminBase = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');

    return [
      `📦 Нове замовлення № ${orderNumber(params.orderId)}`,
      '',
      ...items,
      `💰 Разом: ${money(params.totalAmount)}`,
      '',
      `👤 ${d?.fullName || params.customerName}`,
      ...(d?.phone ? [`📞 ${d.phone}`] : []),
      ...(place ? [`📍 ${place}`] : []),
      ...(payment ? [`💳 ${payment}`] : []),
      ...(comment ? [`💬 ${comment.length > 300 ? `${comment.slice(0, 300)}…` : comment}`] : []),
      ...(adminBase ? ['', `${adminBase}/orders?order=${params.orderId}`] : []),
    ].join('\n');
  }

  private humanReadableReason(reason: string): string {
    const map: Record<string, string> = {
      product_not_found: 'Товар не знайдено',
      ai_failure: 'Помилка AI',
      low_confidence: 'Низька впевненість класифікатора',
      negative_sentiment: 'Негативний настрій клієнта',
      explicit_request: 'Клієнт просить менеджера',
      always_escalate: 'Завжди передавати менеджеру',
      send_failed: 'Не вдалося відправити повідомлення',
      unknown: 'Невідома причина',
      // v2 agent
      customer_asked_for_human: 'Клієнт просить менеджера',
      lost_context: 'AI-агент не зрозумів, чого хоче клієнт',
      complaint_or_return: 'Скарга, повернення або обмін',
      order_change: 'Зміна вже оформленого замовлення',
      payment_check: 'Клієнт надіслав підтвердження оплати — перевірте',
      // agency profile
      needs_person: 'Питання, яке вирішує людина (умови, договір, перенесення дзвінка, зупинка роботи)',
      complaint: 'Скарга: AI-агент нічого не відповів',
      lead_failed: 'Не вдалося передати заявку команді',
      team_question_failed: 'Не вдалося передати питання AI-агента команді',
      team_notice_failed: 'Не вдалося передати команді повідомлення клієнта',
      team_question_taken: 'Команда відповідає клієнту сама',
      team_question_expired: 'Команда не відповіла на питання AI-агента за 24 години',
      // Reasons the model no longer has, kept for handoffs made before Nov 21 2026:
      health_or_safety: "Питання про здоров'я чи безпеку",
      not_in_store_notes: 'Питання, на яке AI-агент не має відповіді',
      unsure: 'AI-агент не впевнений у відповіді',
      other: 'Інша причина',
      ungrounded_reply: 'AI-агент не зміг підтвердити факти для відповіді',
      step_limit: 'AI-агент не зміг завершити відповідь',
      empty_reply: 'AI-агент не сформував відповідь',
      agent_error: 'Помилка AI',
      runner_error: 'Помилка обробки повідомлення',
      order_failed: 'Не вдалося оформити замовлення',
      subscription_expired: 'Підписка неактивна',
      rate_limited: 'Забагато повідомлень за годину — AI-агент зупинився',
    };
    return map[reason] ?? reason;
  }
}
