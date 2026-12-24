// See and tap the AI agent's Telegram cards locally, with a test bot of your own.
//
//   1. @BotFather → /newbot, and put its token in apps/api/.env as TELEGRAM_TEST_BOT_TOKEN
//   2. npm run telegram:cards, and open one of the two links it prints
//
// Runs the real TelegramService and ReplyDraftsService against the local database, and nothing else of the API: no
// Instagram, no workers, no model calls. It asks Telegram for updates itself, so no webhook is needed. The store, its
// contact and the agent's words are invented; the store is deleted on Ctrl+C.
//
// The real bot is never touched: its webhook is production's.

import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AppDataSource } from '../database/data-source';
import { TelegramConnectToken } from '../modules/notifications/entities/telegram-connect-token.entity';
import { TelegramService, type TelegramUpdate } from '../modules/notifications/telegram.service';
import { StoreConfig } from '../modules/engine/entities/store-config.entity';
import { ReplyDraftsService } from '../modules/reply-drafts/reply-drafts.service';

const SLUG = 'telegram-cards-test';
const LINKS_LAST_MS = 9 * 60 * 1000;
const CHECK_EVERY_MS = 15 * 1000;
const CONTACT_WORDS = 'Добрий день! Скільки коштує ведення Instagram для кавʼярні?';
const REPLY =
  'Вітаю! Ведення Instagram у нас від 15 000 грн на місяць: контент-план, зйомка двічі на місяць і щоденні сторіс. Підкажіть, будь ласка, у якому ви місті?';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const botId = (token: string) => token.split(':')[0];

/** The test bot's token, or an error that says what is wrong. Never the real bot's, never production. */
function testToken(): string {
  const token = process.env.TELEGRAM_TEST_BOT_TOKEN?.trim();
  if (process.env.NODE_ENV === 'production') throw new Error('Only for a local run, never in production');
  const host = new URL(process.env.DATABASE_URL ?? 'postgres://unset').hostname;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) throw new Error(`The database is on "${host}", not on this computer`);
  if (!token) throw new Error('Set TELEGRAM_TEST_BOT_TOKEN in apps/api/.env (a bot of your own: @BotFather → /newbot)');
  // By the bot's id: a token BotFather issued again is still the same bot.
  if (botId(token) === botId(process.env.TELEGRAM_BOT_TOKEN ?? '')) {
    throw new Error("TELEGRAM_TEST_BOT_TOKEN is the real bot's. Make a separate one: @BotFather → /newbot");
  }
  return token;
}

async function main(): Promise<void> {
  const token = testToken();
  const stop = new AbortController();
  process.on('SIGINT', () => stop.abort());
  process.on('SIGTERM', () => stop.abort());

  const api = async <T>(method: string, body: Record<string, unknown> = {}): Promise<T> => {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: stop.signal,
    });
    const answer = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!answer.ok) throw new Error(`${method}: ${answer.description ?? res.status}`);
    return answer.result;
  };
  const me = await api<{ username: string }>('getMe');
  await api('deleteWebhook');

  const settings: Record<string, unknown> = {
    'telegram.botToken': token,
    'telegram.botUsername': me.username,
    'admin.baseUrl': process.env.ADMIN_BASE_URL ?? 'http://localhost:5173',
  };
  const config = { get: (key: string) => settings[key] } as never;

  // The shared data source prints every query outside production.
  const db = await new DataSource({ ...AppDataSource.options, logging: false }).initialize();
  const removeStore = async () => {
    await db.query(`DELETE FROM telegram_connect_tokens WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = $1)`, [SLUG]);
    await db.query(`DELETE FROM tenants WHERE slug = $1`, [SLUG]);
  };

  try {
    await removeStore();
    const insert = async (sql: string, params: unknown[]): Promise<string> => (await db.query(`${sql} RETURNING id`, params))[0].id;
    const tenantId = await insert(`INSERT INTO tenants (name, slug, business_type) VALUES ('Тестова студія', $1, 'agency')`, [SLUG]);
    await insert(`INSERT INTO store_configs (tenant_id, agent_profile, operating_mode) VALUES ($1, 'agency', 'hybrid')`, [tenantId]);
    const customerId = await insert(
      `INSERT INTO customers (tenant_id, channel, external_user_id, full_name, username) VALUES ($1, 'test', 'telegram-cards', 'Олена', 'olena.cafe')`,
      [tenantId],
    );
    // Channel `test`: a local API running beside this never answers it on Instagram.
    const conversationId = await insert(`INSERT INTO conversations (tenant_id, customer_id, channel) VALUES ($1, $2, 'test')`, [tenantId, customerId]);
    await insert(
      `INSERT INTO messages (conversation_id, tenant_id, direction, role, text) VALUES ($1, $2, 'inbound', 'user', $3)`,
      [conversationId, tenantId, CONTACT_WORDS],
    );

    const telegram = new TelegramService(config, db.getRepository(TelegramConnectToken), db.getRepository(StoreConfig));
    const drafts = new ReplyDraftsService(db, telegram, config);
    drafts.onModuleInit();

    let cardWanted = false;
    telegram.onCommand('draft', async ({ chatId }) => {
      if (!(await telegram.chatIdsFor(tenantId)).includes(chatId)) return null;
      cardWanted = true;
      return null;
    });

    const draft = async (reply: string, replacesId: string | null = null) => {
      await drafts.create({
        tenantId,
        conversationId,
        customerId,
        mode: 'live',
        traceId: '00000000-0000-4000-8000-000000000000',
        turnStartedAt: new Date(),
        contactWords: CONTACT_WORDS,
        reply,
        extras: [],
        outcome: { reply },
        replacesId,
        delaySeconds: null,
      });
    };

    let linksAt = 0;
    const printLinks = async () => {
      const links = await telegram.generateConnectToken(tenantId);
      linksAt = Date.now();
      console.log(`\nConnect a chat to «Тестова студія» (one use, 10 minutes):\n  private chat  ${links.deepLink}\n  group         ${links.groupLink}`);
    };

    /** What the rest of the API would do next: the agent's rework, the send, the 10-minute check. */
    let chats = 0;
    let checkedAt = Date.now();
    const step = async () => {
      const connected = (await telegram.chatIdsFor(tenantId)).length;
      if (connected > chats) {
        console.log(`Connected: ${connected} chat(s). A card is on its way; /draft posts another.`);
        cardWanted = true;
        await printLinks();
      } else if (Date.now() - linksAt > LINKS_LAST_MS) await printLinks();
      chats = connected;

      const open = await drafts.openDraft(tenantId, conversationId);
      if (open?.status === 'rework') {
        await sleep(2000);
        const revision = await drafts.revision(tenantId, open.id);
        const words = revision?.feedback[revision.feedback.length - 1] ?? '';
        console.log(`Feedback: «${words}»`);
        await draft(`(Тестовий текст: тут AI-агент переписав би відповідь за вашим відгуком «${words}».)`, open.id);
      } else if (open?.status === 'approved') {
        await sleep(1000);
        if (await drafts.claimForSend(tenantId, open.id)) await drafts.delivered(tenantId, open.id, 'sent');
        console.log('Approved: marked as sent (nothing is sent anywhere).');
      }
      if (cardWanted && connected > 0) {
        cardWanted = false;
        await draft(REPLY);
      }
      if (Date.now() - checkedAt > CHECK_EVERY_MS) {
        checkedAt = Date.now();
        await drafts.checkOpen();
      }
    };

    console.log(`@${me.username} is listening. Ctrl+C stops it and deletes the test store.`);
    await printLinks();
    let offset = 0;
    while (!stop.signal.aborted) {
      try {
        const updates = await api<Array<TelegramUpdate & { update_id: number }>>('getUpdates', { offset, timeout: 3 });
        for (const update of updates) {
          offset = update.update_id + 1;
          await telegram.handleUpdate(update);
        }
        await step();
      } catch (err) {
        if (stop.signal.aborted) break;
        console.error(`! ${(err as Error).message}`);
        await sleep(3000);
      }
    }
  } finally {
    await removeStore();
    await db.destroy();
    console.log('\nThe test store is deleted.');
  }
}

main().catch((err) => {
  console.error(`✗ ${(err as Error).message}`);
  process.exit(1);
});
