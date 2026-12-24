import {
  ANSWER_COMMAND,
  MAX_NOTICES_PER_CONVERSATION_PER_DAY,
  MAX_NOTICES_PER_STORE_PER_DAY,
  MAX_QUESTIONS_PER_CONVERSATION_PER_DAY,
  MAX_QUESTIONS_PER_STORE_PER_DAY,
  TeamQuestionsService,
} from './team-questions.service';
import type { ReaderInput, TeamReading } from './team-message-reader';
import { PLAIN_REPLY_HINT, noticeText, questionText, READ_FAILED_TEXT, SEVERAL_STORES_TEXT, USAGE_TEXT } from './team-questions-text';
import { factLine, TEAM_HEADING } from './notes-facts';

const T = 't1';
const CONV = 'c1';
const CUST = 'u1';

interface QuestionRow {
  id: string;
  tenant_id: string;
  number: number;
  conversation_id: string;
  customer_id: string;
  mode: 'live' | 'demo';
  about: 'agency' | 'contact';
  question: string | null;
  contact_words: string | null;
  status: 'open' | 'answered' | 'taken' | 'expired';
  relayed_at: Date | null;
  telegram_messages: Array<{ chatId: string; messageId: number }>;
  username: string | null;
  full_name: string | null;
}

const question = (over: Partial<QuestionRow> = {}): QuestionRow => ({
  id: 'q12',
  tenant_id: T,
  number: 12,
  conversation_id: CONV,
  customer_id: CUST,
  mode: 'live',
  about: 'agency',
  question: 'Чи ведемо ми LinkedIn і яка ціна?',
  contact_words: 'Скільки коштує ведення LinkedIn?',
  status: 'open',
  relayed_at: null,
  telegram_messages: [{ chatId: '111', messageId: 501 }],
  username: 'olena.cafe',
  full_name: 'Олена',
  ...over,
});

interface FactRow {
  id: string;
  number: number;
  scope: 'store' | 'contact';
  customer_id: string | null;
  text: string;
  question_number: number | null;
  question_customer_id: string | null;
  username: string | null;
  full_name: string | null;
}

const fact = (over: Partial<FactRow> = {}): FactRow => ({
  id: 'f7',
  number: 7,
  scope: 'store',
  customer_id: null,
  text: 'Ведення LinkedIn — від 14 000 грн на місяць.',
  question_number: null,
  question_customer_id: null,
  username: null,
  full_name: null,
  ...over,
});

const reading = (over: Partial<TeamReading> = {}): TeamReading => ({
  kind: 'answer',
  question: 12,
  reply: 'Так, LinkedIn ведемо: від 14 000 грн на місяць.',
  keep: [{ scope: 'store', text: 'Ведення LinkedIn — від 14 000 грн на місяць.', replaces: null }],
  contact: null,
  forget: [],
  rescope: [],
  understood: 'Відповідь на №12.',
  ...over,
});

interface Options {
  open?: QuestionRow[];
  byId?: QuestionRow | null;
  byNumber?: QuestionRow | null;
  facts?: FactRow[];
  reading?: TeamReading | null;
  windowOpen?: boolean;
  rearmed?: boolean;
  recorded?: boolean;
  taken?: boolean;
  /** The INSERT that claims a question's number returns a row. */
  inserted?: boolean;
  stores?: Array<{ tenant_id: string; agent_profile: string }>;
  replied?: { id: string; tenant_id: string } | null;
  customer?: { id: string; username: string | null; full_name: string | null } | null;
  identity?: { username?: string | null; full_name?: string | null; phone?: string | null };
  askRow?: { open_number: number | null; conversation_today: number; store_today: number };
  turnQuestions?: unknown[];
  /** The agency's notes; by default the store-wide `facts` as the team's lines in them. */
  notes?: string | null;
  contactFacts?: string[];
  reminders?: unknown[];
  earlyReminders?: unknown[];
  expiries?: unknown[];
  undelivered?: QuestionRow[];
  /** Live messages about a client that no chat got. */
  undeliveredNotices?: Array<Record<string, unknown>>;
  listed?: unknown[];
  removed?: boolean;
  workerEnabled?: boolean;
  configured?: boolean;
  /** The INSERT of a message to the team returns a row (stage 3e). */
  noticeInserted?: boolean;
  tellRow?: { conversation_today: number; store_today: number };
}

function setup(opts: Options = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let factNumber = 20;
  const storeFactRows = (opts.facts ?? []).filter((f) => f.scope === 'store');
  const notes = {
    doc:
      opts.notes !== undefined
        ? opts.notes
        : storeFactRows.length > 0
          ? [TEAM_HEADING, ...storeFactRows.map((f) => factLine(f.number, f.text))].join('\n')
          : null,
  };
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    queries.push({ sql: s, params });
    if (s.startsWith('SELECT pg_advisory_xact_lock')) return [{}];
    if (s.startsWith('INSERT INTO team_questions')) return opts.inserted === false ? [] : [{ id: 'q13', number: 13 }];
    if (s.startsWith('INSERT INTO team_notices')) return opts.noticeInserted === false ? [] : [{ id: 'n7' }];
    if (s.startsWith('SELECT (SELECT count(*)::int FROM team_notices')) return [opts.tellRow ?? { conversation_today: 0, store_today: 0 }];
    if (s.startsWith('INSERT INTO team_facts')) return [{ id: `f${++factNumber}`, number: factNumber }];
    if (s.startsWith('SELECT full_name, username FROM customers')) return [{ full_name: 'Олена', username: 'olena.cafe' }];
    if (s.startsWith('SELECT (SELECT number FROM team_questions')) {
      return [opts.askRow ?? { open_number: null, conversation_today: 0, store_today: 0 }];
    }
    if (s.startsWith('SELECT id, number, about, question, answer, status FROM team_questions')) return opts.turnQuestions ?? [];
    if (s.startsWith('SELECT knowledge_doc FROM store_configs')) return [{ knowledge_doc: notes.doc }];
    if (s.startsWith('UPDATE store_configs SET knowledge_doc')) {
      notes.doc = params[1] as string | null;
      return [[], 1];
    }
    if (s.startsWith('SELECT f.id, f.number, q.number AS question_number')) {
      return (opts.facts ?? []).filter((f) => (params[1] as number[]).includes(f.number)).map((f) => ({
        id: f.id,
        number: f.number,
        question_number: f.question_number,
        question_customer_id: f.question_customer_id,
      }));
    }
    if (s.startsWith('DELETE FROM team_facts')) {
      const ids = params[1] as string[];
      const gone = (opts.facts ?? []).filter((f) => ids.includes(f.id)).map((f) => ({ number: f.number, scope: f.scope }));
      return [gone, gone.length];
    }
    if (s.includes("scope = 'contact' AND customer_id = $2")) {
      return (opts.contactFacts ?? []).map((text) => ({ text, kept_at: '2026-12-03T09:00:00.000Z' }));
    }
    if (s.startsWith('SELECT id, number FROM team_questions')) return [{ id: 'q3', number: 3 }];
    if (s.startsWith('SELECT id, tenant_id FROM team_questions')) return opts.replied ? [opts.replied] : [];
    if (s.includes("q.status = 'open' AND q.mode = $2")) return opts.open ?? [];
    if (s.includes('WHERE q.id = $1 AND q.tenant_id = $2')) return opts.byId ? [opts.byId] : [];
    if (s.includes('WHERE q.tenant_id = $1 AND q.number = $2')) return opts.byNumber ? [opts.byNumber] : [];
    if (s.includes("q.telegram_messages = '[]'::jsonb")) return opts.undelivered ?? [];
    if (s.includes("n.telegram_messages = '[]'::jsonb")) return opts.undeliveredNotices ?? [];
    if (s.startsWith('SELECT f.id, f.number, f.scope, f.customer_id')) return (opts.facts ?? []).filter((f) => f.scope === 'contact');
    if (s.startsWith('SELECT f.id, f.number, f.scope, f.text, f.kept_at')) return opts.listed ?? [];
    if (s.startsWith('SELECT name FROM tenants')) return [{ name: 'Пробний кадр (demo)' }];
    if (s.startsWith('SELECT max(created_at) >')) return [{ open: opts.windowOpen ?? true }];
    if (s.startsWith('SELECT username, full_name, phone FROM customers')) {
      return [{ username: 'olena.cafe', full_name: 'Олена Коваль', phone: null, ...opts.identity }];
    }
    if (s.startsWith('SELECT contact_telegram, contact_name, contact_phone FROM lead_briefs')) return [];
    if (s.startsWith('SELECT id, username, full_name FROM customers')) return opts.customer === null ? [] : [opts.customer ?? { id: 'u9', username: 'petro.shop', full_name: 'Петро' }];
    if (s.startsWith("UPDATE team_questions SET status = 'answered'")) return opts.recorded === false ? [[], 0] : [[{ id: 'q12' }], 1];
    if (s.startsWith("UPDATE team_questions SET status = 'taken'")) return opts.taken === false ? [[], 0] : [[{ id: 'q12' }], 1];
    if (s.startsWith("UPDATE team_questions SET status = 'expired'")) return [[{ id: 'q12' }], 1];
    if (s.startsWith('UPDATE team_questions q SET reminded_at')) return [opts.reminders ?? [], (opts.reminders ?? []).length];
    if (s.startsWith('UPDATE team_questions q SET early_reminded_at')) return [opts.earlyReminders ?? [], (opts.earlyReminders ?? []).length];
    if (s.startsWith("UPDATE team_questions q SET status = 'expired'")) return [opts.expiries ?? [], (opts.expiries ?? []).length];
    if (s.startsWith('UPDATE conversations c SET reply_due_at')) return opts.rearmed === false ? [[], 0] : [[{ id: CONV }], 1];
    if (s.startsWith("UPDATE team_facts SET removed_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2 AND scope = 'contact' AND removed_at IS NULL RETURNING")) {
      return opts.removed === false ? [[], 0] : [[{ id: 'f7' }], 1];
    }
    return [[], 1];
  });
  const dataSource = { query, transaction: jest.fn(async (work: (m: { query: typeof query }) => unknown) => work({ query })) };
  const telegram = {
    onCommand: jest.fn(),
    onReply: jest.fn(),
    tenantsOfChat: jest.fn(async (_chatId: string) =>
      (opts.stores ?? [{ tenant_id: T, agent_profile: 'agency' }]).map((r) => ({ tenantId: r.tenant_id, agentProfile: r.agent_profile })),
    ),
    configured: jest.fn(() => opts.configured ?? true),
    postToTenant: jest.fn(async (_tenantId: string, _text: string) => [{ chatId: '111', messageId: 777 }]),
    replyIn: jest.fn(async (_messages: unknown[], _text: string) => [{ chatId: '111', messageId: 888 }]),
  };
  const reader = {
    read: jest.fn(async (_input: ReaderInput) => ({ reading: opts.reading === undefined ? reading() : opts.reading, model: 'm', ms: 1 })),
  };
  const values: Record<string, unknown> = { 'admin.baseUrl': 'https://platform.directmate.app/', 'teamQuestions.workerEnabled': opts.workerEnabled ?? true };
  const config = { get: (key: string) => values[key] };
  const alerts = { undelivered: jest.fn(async (_report: Record<string, unknown>) => undefined) };
  const service = new TeamQuestionsService(dataSource as never, telegram as never, reader as never, config as never, alerts as never);
  const find = (prefix: string) => queries.filter((q) => q.sql.startsWith(prefix));
  return { service, queries, telegram, reader, find, dataSource, notes, alerts };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('TeamQuestionsService: asking', () => {
  it('numbers a live question for the store in one INSERT that keeps the limits, sends it, and stores where it went', async () => {
    const t = setup();
    const asked = await t.service.ask({
      tenantId: T,
      conversationId: CONV,
      customerId: CUST,
      about: 'agency',
      question: 'Чи ведемо ми LinkedIn і яка ціна?',
      contactWords: 'Скільки коштує ведення LinkedIn?',
      mode: 'live',
    });
    expect(asked).toEqual({ id: 'q13', number: 13, question: 'Чи ведемо ми LinkedIn і яка ціна?', text: expect.any(String) });
    expect(asked!.text).toBe(
      [
        '❓ AI-агенту потрібна відповідь (№13)',
        'Чи ведемо ми LinkedIn і яка ціна?',
        '',
        'Клієнт: Олена @olena.cafe',
        '«Скільки коштує ведення LinkedIn?»',
        '',
        'Клієнт поки без відповіді: AI-агент напише йому, щойно ви відповісте.',
        'Відповісти: /answer ваш текст, у відповідь на це повідомлення',
        'https://platform.directmate.app/conversations/c1',
      ].join('\n'),
    );
    const [insert] = t.find('INSERT INTO team_questions');
    expect(insert.params).toEqual([
      T,
      CONV,
      CUST,
      'live',
      'agency',
      'Чи ведемо ми LinkedIn і яка ціна?',
      'Скільки коштує ведення LinkedIn?',
      MAX_QUESTIONS_PER_CONVERSATION_PER_DAY,
      MAX_QUESTIONS_PER_STORE_PER_DAY,
    ]);
    expect(insert.sql).toContain("NOT EXISTS (SELECT 1 FROM team_questions WHERE conversation_id = $2::uuid AND status = 'open')");
    expect(insert.sql).toContain('COALESCE((SELECT max(number) FROM team_questions WHERE tenant_id = $1::uuid), 0) + 1');
    expect(t.find('SELECT pg_advisory_xact_lock')[0].params).toEqual([`team_questions:${T}`]);
    await flush();
    expect(t.telegram.postToTenant).toHaveBeenCalledWith(T, asked!.text);
    expect(t.find('UPDATE team_questions SET telegram_messages')[0].params).toEqual(['q13', JSON.stringify([{ chatId: '111', messageId: 777 }])]);
  });

  it('records a demo question without sending it, and returns null when the claim fails', async () => {
    const demo = setup();
    const asked = await demo.service.ask({ tenantId: T, conversationId: CONV, customerId: CUST, about: 'contact', question: 'Чи обіцяли?', contactWords: '', mode: 'demo' });
    expect(asked?.number).toBe(13);
    await flush();
    expect(demo.telegram.postToTenant).not.toHaveBeenCalled();

    const claimed = setup({ inserted: false });
    expect(await claimed.service.ask({ tenantId: T, conversationId: CONV, customerId: CUST, about: 'agency', question: 'Ще?', contactWords: '', mode: 'live' })).toBeNull();
    expect(claimed.telegram.postToTenant).not.toHaveBeenCalled();
  });

  it('says why the tool may not ask: a question open here, or a daily limit', async () => {
    const scope = { tenantId: T, conversationId: CONV, customerId: CUST };
    expect(await setup().service.askCheck(scope)).toEqual({ ok: true });
    expect(await setup({ askRow: { open_number: 12, conversation_today: 1, store_today: 1 } }).service.askCheck(scope)).toEqual({
      ok: false,
      reason: 'open',
      number: 12,
    });
    expect(await setup({ askRow: { open_number: null, conversation_today: 3, store_today: 3 } }).service.askCheck(scope)).toEqual({
      ok: false,
      reason: 'conversation_limit',
    });
    expect(await setup({ askRow: { open_number: null, conversation_today: 1, store_today: 30 } }).service.askCheck(scope)).toEqual({
      ok: false,
      reason: 'store_limit',
    });
  });

  it("gives the agent this conversation's open question and unrelayed answers and this contact's facts (the store's are in the notes)", async () => {
    const t = setup({
      turnQuestions: [
        { id: 'q3', number: 3, about: 'agency', question: 'Чи ведемо LinkedIn?', answer: 'Так, від 14 000.', status: 'answered' },
        { id: 'q4', number: 4, about: 'contact', question: 'Чи обіцяли?', answer: null, status: 'open' },
      ],
      contactFacts: ['Зйомка в четвер о 10:00.'],
    });
    expect(await t.service.forTurn({ tenantId: T, conversationId: CONV, customerId: CUST })).toEqual({
      open: { number: 4, about: 'contact', question: 'Чи обіцяли?' },
      answers: [{ id: 'q3', number: 3, question: 'Чи ведемо LinkedIn?', answer: 'Так, від 14 000.' }],
      // With the day each was kept: «завтра» in a fact counts from then.
      contactFacts: [{ text: 'Зйомка в четвер о 10:00.', keptAt: new Date('2026-12-03T09:00:00.000Z') }],
    });
    expect(t.queries.find((q) => q.sql.includes("scope = 'contact' AND customer_id = $2"))?.sql).toMatch(/^SELECT text, kept_at FROM/);
    // A lead's facts by the contact, in any of their conversations; no query for the store's (they're in the notes).
    expect(t.queries.find((q) => q.sql.includes("scope = 'contact' AND customer_id = $2"))?.params).toEqual([T, CUST, 20]);
    expect(t.queries.some((q) => q.sql.includes("scope = 'store'"))).toBe(false);
  });

  it('marks answers relayed, and lets a manager writing in the chat take its open question', async () => {
    const t = setup();
    expect(await t.service.unrelayed(T, CONV)).toEqual([{ id: 'q3', number: 3 }]);
    await t.service.markRelayed(T, ['q3']);
    expect(t.find('UPDATE team_questions SET relayed_at')[0].params).toEqual([T, ['q3']]);
    await t.service.markRelayed(T, []);
    expect(t.find('UPDATE team_questions SET relayed_at')).toHaveLength(1);

    const closing = setup();
    await closing.service.managerWrote(T, CONV);
    const [taken] = closing.find("UPDATE team_questions SET status = 'taken'");
    expect(taken.params).toEqual([T, CONV]);
    expect(taken.sql).toContain("(status = 'open' OR (status = 'answered' AND relayed_at IS NULL))");
  });
});

describe('TeamQuestionsService: telling the team about a current client (stage 3e)', () => {
  const TELL = {
    tenantId: T,
    conversationId: CONV,
    customerId: CUST,
    note: 'Клієнт погодив чорновий монтаж трьох рілсів: можна публікувати.',
    contactWords: 'Все супер, публікуйте 👍',
  };

  it('records a live message in one INSERT that keeps the limits, under the store lock, sends it, and stores where it went', async () => {
    const t = setup();
    const told = await t.service.tell({ ...TELL, mode: 'live' });
    expect(told).toEqual({ id: 'n7', note: TELL.note, text: expect.any(String) });
    expect(told!.text).toBe(
      [
        '📌 Клієнт пише: Олена @olena.cafe',
        'Клієнт погодив чорновий монтаж трьох рілсів: можна публікувати.',
        '💬 «Все супер, публікуйте 👍»',
        '',
        'AI-агент відповів, що команда отримала. Відповісти можна в Direct.',
        'https://platform.directmate.app/conversations/c1',
      ].join('\n'),
    );
    const [insert] = t.find('INSERT INTO team_notices');
    expect(insert.params).toEqual([T, CONV, CUST, 'live', TELL.note, TELL.contactWords, MAX_NOTICES_PER_CONVERSATION_PER_DAY, MAX_NOTICES_PER_STORE_PER_DAY]);
    expect(insert.sql).toContain("conversation_id = $2::uuid AND created_at > now() - interval '1 day') < $7::int");
    expect(insert.sql).toContain("$4::text <> 'live' OR");
    expect(t.find('SELECT pg_advisory_xact_lock')[0].params).toEqual([`team_notices:${T}`]);
    await flush();
    expect(t.telegram.postToTenant).toHaveBeenCalledWith(T, told!.text);
    expect(t.find('UPDATE team_notices SET telegram_messages')[0].params).toEqual(['n7', JSON.stringify([{ chatId: '111', messageId: 777 }])]);
  });

  it('records a demo message without sending it, and returns null when a limit was reached since the tool checked', async () => {
    const demo = setup();
    expect((await demo.service.tell({ ...TELL, mode: 'demo' }))?.id).toBe('n7');
    await flush();
    expect(demo.telegram.postToTenant).not.toHaveBeenCalled();

    const full = setup({ noticeInserted: false });
    expect(await full.service.tell({ ...TELL, mode: 'live' })).toBeNull();
    await flush();
    expect(full.telegram.postToTenant).not.toHaveBeenCalled();
  });

  it('cuts the note to 500 characters and the client\'s words to 1000, and stores no empty quote', async () => {
    const t = setup();
    await t.service.tell({ ...TELL, note: `  ${'н'.repeat(600)}  `, contactWords: 'с'.repeat(1200), mode: 'demo' });
    const [insert] = t.find('INSERT INTO team_notices');
    expect((insert.params[4] as string).length).toBe(500);
    expect((insert.params[5] as string).length).toBe(1000);
    const empty = setup();
    await empty.service.tell({ ...TELL, contactWords: '   ', mode: 'demo' });
    expect(empty.find('INSERT INTO team_notices')[0].params[5]).toBeNull();
  });

  it('says why the tool may not pass a message on: 5 a day per conversation, 50 live a day per store', async () => {
    const scope = { tenantId: T, conversationId: CONV, customerId: CUST };
    expect(MAX_NOTICES_PER_CONVERSATION_PER_DAY).toBe(5);
    expect(MAX_NOTICES_PER_STORE_PER_DAY).toBe(50);
    expect(await setup().service.tellCheck(scope)).toEqual({ ok: true });
    expect(await setup({ tellRow: { conversation_today: 4, store_today: 49 } }).service.tellCheck(scope)).toEqual({ ok: true });
    expect(await setup({ tellRow: { conversation_today: 5, store_today: 5 } }).service.tellCheck(scope)).toEqual({
      ok: false,
      reason: 'conversation_limit',
    });
    expect(await setup({ tellRow: { conversation_today: 1, store_today: 50 } }).service.tellCheck(scope)).toEqual({ ok: false, reason: 'store_limit' });
    const t = setup();
    await t.service.tellCheck(scope);
    const [check] = t.find('SELECT (SELECT count(*)::int FROM team_notices');
    expect(check.params).toEqual([T, CONV]);
    expect(check.sql).toContain("tenant_id = $1 AND mode = 'live'");
  });
});

describe('noticeText (stage 3e)', () => {
  it("leaves out an empty quote and a missing link, and keeps the owner's word «AI-агент»", () => {
    const text = noticeText({ contact: 'контакт без імені', note: 'Клієнт надіслав нові фото для рілсів.', contactWords: null }, null);
    expect(text).toBe(
      [
        '📌 Клієнт пише: контакт без імені',
        'Клієнт надіслав нові фото для рілсів.',
        '',
        'AI-агент відповів, що команда отримала. Відповісти можна в Direct.',
      ].join('\n'),
    );
    expect(text).not.toMatch(/бот/i);
  });

  it("quotes up to 1000 characters of the client's words: they are the edits themselves", () => {
    const text = noticeText({ contact: 'Олена', note: 'Правки до рілсів.', contactWords: `${'п'.repeat(1100)}` }, null);
    expect(text).toContain(`💬 «${'п'.repeat(1000)}…»`);
  });

  it("keeps the client's messages on their own lines, so two don't read as one sentence", () => {
    const words = 'Дякую, зараз подивимось\nУ другому відео поміняйте музику,  а в першому приберіть напис\n\n';
    const text = noticeText({ contact: 'Олена', note: 'Правки до двох рілсів.', contactWords: words }, null);
    expect(text).toContain('💬 «Дякую, зараз подивимось\nУ другому відео поміняйте музику, а в першому приберіть напис»');
  });
});

describe('questionText', () => {
  it("quotes the contact's messages on one line, kept apart with « / »", () => {
    const text = questionText(
      { number: 1, contact: 'Олена', question: 'Коли буде готовий монтаж?', contactWords: 'Дякуємо, чекаємо!\nДобрий день! Коли буде готовий монтаж?' },
      null,
    );
    expect(text).toContain('Клієнт: Олена\n«Дякуємо, чекаємо! / Добрий день! Коли буде готовий монтаж?»');
  });
});

describe('TeamQuestionsService: the command', () => {
  it('registers /answer with Telegram, with its line for the menu', () => {
    const t = setup();
    t.service.onModuleInit();
    expect(t.telegram.onCommand).toHaveBeenCalledWith('answer', expect.any(Function), ANSWER_COMMAND.description);
  });

  it('answers a plain reply to a question only with how to answer: nothing is read, sent or kept', async () => {
    const t = setup({ replied: { id: 'q12', tenant_id: T } });
    t.service.onModuleInit();
    expect(t.telegram.onReply).toHaveBeenCalledWith(expect.any(Function));
    const reply = { chatId: '111', messageId: 9, replyToMessageId: 501, text: 'так, приїдемо о 9', by: 'Оля' };
    expect(await t.service.plainReply(reply)).toEqual({ answer: PLAIN_REPLY_HINT });
    expect(t.find('SELECT id, tenant_id FROM team_questions')[0].params).toEqual([[T], JSON.stringify([{ chatId: '111', messageId: 501 }])]);
    expect(t.reader.read).not.toHaveBeenCalled();
    expect(t.queries.some((q) => /^(UPDATE|INSERT|DELETE)/.test(q.sql))).toBe(false);
    expect(PLAIN_REPLY_HINT).toContain('/answer ваш текст');

    // A reply to anything else (a draft card), or in a chat of no agency store, is someone else's.
    expect(await setup({ replied: null }).service.plainReply(reply)).toBeNull();
    const shop = setup({ stores: [{ tenant_id: T, agent_profile: 'shop' }], replied: { id: 'q12', tenant_id: T } });
    expect(await shop.service.plainReply(reply)).toBeNull();
  });

  it('answers only a chat connected to a store whose agent asks its team', async () => {
    const none = setup({ stores: [] });
    expect(await none.service.answerCommand({ name: 'answer', chatId: '999', messageId: 1, text: 'так', replyToMessageId: null })).toBeNull();
    expect(none.reader.read).not.toHaveBeenCalled();
    const shop = setup({ stores: [{ tenant_id: T, agent_profile: 'shop' }] });
    expect(await shop.service.answerCommand({ name: 'answer', chatId: '111', messageId: 1, text: 'так', replyToMessageId: null })).toBeNull();
    expect(shop.reader.read).not.toHaveBeenCalled();
    expect(none.telegram.tenantsOfChat).toHaveBeenCalledWith('999');
  });

  it('pins the store and the question by the replied message; a chat of several stores must reply', async () => {
    const replied = setup({ replied: { id: 'q12', tenant_id: T }, byId: question() });
    const reply = await replied.service.answerCommand({ name: 'answer', chatId: '111', messageId: 9, text: 'так, від 14 000', replyToMessageId: 501 });
    expect(replied.find('SELECT id, tenant_id FROM team_questions')[0].params).toEqual([[T], JSON.stringify([{ chatId: '111', messageId: 501 }])]);
    expect(reply).toContain('✅ Олена @olena.cafe\nAI-агент зараз передасть клієнту: «');

    const several = setup({ stores: [{ tenant_id: T, agent_profile: 'agency' }, { tenant_id: 't2', agent_profile: 'agency' }] });
    expect(await several.service.answerCommand({ name: 'answer', chatId: '111', messageId: 9, text: 'так', replyToMessageId: null })).toBe(
      SEVERAL_STORES_TEXT,
    );
    expect(several.reader.read).not.toHaveBeenCalled();
  });

  it('asks for the text after an empty /answer, without reading anything', async () => {
    const t = setup();
    expect((await t.service.answerFromTeam({ tenantId: T, text: '  ', mode: 'live' })).reply).toBe(USAGE_TEXT);
    expect(t.reader.read).not.toHaveBeenCalled();
  });
});

describe("TeamQuestionsService: what the team's message does", () => {
  it('answers the only open question: stored, the reply re-armed, a store fact kept, all said back in words', async () => {
    const t = setup({ open: [question()] });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'так, ведемо, від 14 000 грн на місяць', mode: 'live' });
    expect(outcome).toMatchObject({ action: 'answered', question: { id: 'q12', number: 12, conversationId: CONV }, relayConversationId: CONV });
    expect(outcome.kept).toEqual([{ id: 'f21', number: 21, scope: 'store', text: 'Ведення LinkedIn — від 14 000 грн на місяць.' }]);
    expect(outcome.reply).toBe(
      [
        '✅ Олена @olena.cafe',
        'AI-агент зараз передасть клієнту: «Так, LinkedIn ведемо: від 14 000 грн на місяць.»',
        '',
        "💾 Запам'ятав для всіх клієнтів: «Ведення LinkedIn — від 14 000 грн на місяць.»",
        'Це рядок №21 у нотатках агенції. Прибрати: /answer забудь №21',
      ].join('\n'),
    );
    // The store-wide answer is a line in the agency's notes, written under a lock on the store's row.
    expect(t.notes.doc).toBe(`${TEAM_HEADING}\n- №21 · Ведення LinkedIn — від 14 000 грн на місяць.`);
    expect(t.find('SELECT knowledge_doc FROM store_configs WHERE tenant_id = $1 FOR UPDATE')).toHaveLength(1);
    expect(t.find("UPDATE team_questions SET status = 'answered'")[0].params).toEqual(['q12', 'Так, LinkedIn ведемо: від 14 000 грн на місяць.']);
    const [rearm] = t.find('UPDATE conversations c SET reply_due_at');
    expect(rearm.params).toEqual([CONV, T, 'active', 'user', 24]);
    expect(rearm.sql).toContain("c.channel = 'instagram'");
    const [kept] = t.find('INSERT INTO team_facts');
    expect(kept.params).toEqual([T, 'store', null, 'Ведення LinkedIn — від 14 000 грн на місяць.', 'q12', CONV]);
    // The reader saw the store's open questions and facts.
    expect(t.reader.read.mock.calls[0][0]).toMatchObject({ agencyName: 'Пробний кадр (demo)', open: [{ number: 12, about: 'agency' }], pinned: null });
  });

  it('asks back, keeping and sending nothing, when several questions are open and none was named', async () => {
    const t = setup({ open: [question(), question({ id: 'q13', number: 13, username: 'petro.shop', full_name: 'Петро', contact_words: 'А Threads?' })] });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'так, від 14 000', mode: 'live' });
    expect(outcome.action).toBe('asked_back');
    expect(outcome.reply).toContain('❓ На яке питання ця відповідь? Відкриті:');
    expect(outcome.reply).toContain('№13 · Петро @petro.shop: «А Threads?»');
    expect(t.find('UPDATE')).toHaveLength(0);
    expect(t.find('INSERT')).toHaveLength(0);
  });

  it('takes a question named by a leading №, among several open', async () => {
    const t = setup({ open: [question(), question({ id: 'q13', number: 13 })], byNumber: question({ id: 'q13', number: 13 }) });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: '№13 так, ведемо', mode: 'live' });
    expect(outcome.question?.number).toBe(13);
    expect(t.queries.find((q) => q.sql.includes('q.number = $2'))?.params).toEqual([T, 13, 'live']);
  });

  it('narrows a fact from a question about the contact to that lead, and says how to correct it', async () => {
    const t = setup({
      open: [question({ about: 'contact', question: 'Чи обіцяли їй 5 відео безкоштовно?' })],
      reading: reading({
        reply: 'Ні, безкоштовних відео не обіцяли.',
        keep: [{ scope: 'store', text: 'Безкоштовних відео цьому клієнту не обіцяли.', replaces: null }],
      }),
    });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'ні', mode: 'live' });
    expect(outcome.kept).toEqual([expect.objectContaining({ scope: 'contact' })]);
    expect(t.find('INSERT INTO team_facts')[0].params).toEqual([T, 'contact', CUST, 'Безкоштовних відео цьому клієнту не обіцяли.', 'q12', CONV]);
    expect(outcome.reply).toContain(
      "💾 Запам'ятав тільки для цього клієнта (Олена @olena.cafe): «Безкоштовних відео цьому клієнту не обіцяли.»\nЦе факт №21. Прибрати: /answer забудь №21",
    );
    // A question about the contact: there's nothing to widen.
    expect(outcome.reply).not.toContain('Для всіх клієнтів');
  });

  it('offers to widen a lead\'s fact from a question about the agency, and keeps both kinds from one answer', async () => {
    const t = setup({
      open: [question()],
      reading: reading({
        keep: [
          { scope: 'store', text: 'Ведення LinkedIn — від 14 000 грн на місяць.', replaces: null },
          { scope: 'contact', text: 'LinkedIn для цього клієнта — 12 000 грн на місяць.', replaces: null },
        ],
      }),
    });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'від 14 000, але їй можна 12 000', mode: 'live' });
    expect(outcome.kept.map((k) => k.scope)).toEqual(['store', 'contact']);
    expect(outcome.reply).toContain('Для всіх клієнтів: /answer зроби №22 для всіх · Прибрати: /answer забудь №22');
  });

  it('keeps for the lead a store line that still names them (the backstop)', async () => {
    const t = setup({ open: [question()], reading: reading({ keep: [{ scope: 'store', text: 'Олені зробимо LinkedIn за 12 000 грн.', replaces: null }] }) });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'для всіх 12 000', mode: 'live' });
    expect(outcome.kept[0].scope).toBe('contact');
    expect(outcome.reply).not.toContain('Для всіх клієнтів');
  });

  it('replaces an outdated store fact with the newer one', async () => {
    const t = setup({
      facts: [fact()],
      reading: reading({ kind: 'facts', question: null, reply: null, keep: [{ scope: 'store', text: 'Ведення LinkedIn — від 16 000 грн на місяць.', replaces: 7 }], understood: 'Нова ціна LinkedIn.' }),
    });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'LinkedIn тепер від 16 000', mode: 'live' });
    expect(outcome.action).toBe('facts');
    const [replaced] = t.find('UPDATE team_facts SET removed_at = now(), replaced_by');
    expect(replaced.params).toEqual(['f7', T, 'f21']);
    expect(outcome.reply).toContain('Зрозумів так: Нова ціна LinkedIn.');
    expect(outcome.reply).toContain(
      "💾 Запам'ятав для всіх клієнтів: «Ведення LinkedIn — від 16 000 грн на місяць.»\nЦе рядок №21 у нотатках агенції, замість №7.",
    );
    // In place of the old line.
    expect(t.notes.doc).toBe(`${TEAM_HEADING}\n- №21 · Ведення LinkedIn — від 16 000 грн на місяць.`);
  });

  it("doesn't replace a fact of another scope: both stay", async () => {
    const t = setup({
      facts: [fact({ scope: 'contact', customer_id: 'u5' })],
      reading: reading({ kind: 'facts', question: null, reply: null, keep: [{ scope: 'store', text: 'Нова ціна.', replaces: 7 }] }),
    });
    await t.service.answerFromTeam({ tenantId: T, text: 'нова ціна', mode: 'live' });
    expect(t.find('UPDATE team_facts SET removed_at = now(), replaced_by')).toHaveLength(0);
  });

  it('keeps a fact with no question for the store, or for the contact the message names by @username', async () => {
    const store = setup({ reading: reading({ kind: 'facts', question: null, reply: null, keep: [{ scope: 'store', text: 'З Дніпром не працюємо.', replaces: null }] }) });
    expect((await store.service.answerFromTeam({ tenantId: T, text: "запам'ятай: з Дніпром не працюємо", mode: 'live' })).kept[0].scope).toBe('store');

    const named = setup({
      reading: reading({ kind: 'facts', question: null, reply: null, contact: '@Petro.Shop', keep: [{ scope: 'store', text: 'Зйомка в пʼятницю.', replaces: null }] }),
    });
    const outcome = await named.service.answerFromTeam({ tenantId: T, text: "запам'ятай для @petro.shop: зйомка в пʼятницю", mode: 'live' });
    expect(named.find('SELECT id, username, full_name FROM customers')[0].params).toEqual([T, 'petro.shop']);
    expect(named.find('INSERT INTO team_facts')[0].params).toEqual([T, 'contact', 'u9', 'Зйомка в пʼятницю.', null, null]);
    expect(outcome.reply).toContain("Запам'ятав тільки для цього клієнта (Петро @petro.shop)");

    const unknown = setup({
      customer: null,
      reading: reading({ kind: 'facts', question: null, reply: null, contact: 'nobody', keep: [{ scope: 'contact', text: 'Щось.', replaces: null }] }),
    });
    const missing = await unknown.service.answerFromTeam({ tenantId: T, text: "запам'ятай для @nobody: щось", mode: 'live' });
    expect(unknown.find('INSERT INTO team_facts')).toHaveLength(0);
    expect(missing.reply).toContain('Не знайшов контакт @nobody');
  });

  it('forgets a fact by its number, and says when it has none', async () => {
    const t = setup({ facts: [fact()], reading: reading({ kind: 'facts', question: null, reply: null, keep: [], forget: [7, 9] }) });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'забудь №7 і №9', mode: 'live' });
    expect(t.find('UPDATE team_facts SET removed_at = now(), updated_at = now()')[0].params).toEqual(['f7', T]);
    expect(outcome.reply).toContain('🗑 Прибрав із нотаток агенції №7: «Ведення LinkedIn — від 14 000 грн на місяць.»');
    expect(outcome.reply).toContain('Факту №9 не знайшов.');
    // Its line, and the empty heading with it, left the notes.
    expect(t.notes.doc).toBeNull();
  });

  it("works on the notes as the owner left them: an edited line's new text, a numbered line they wrote, one they unnumbered", async () => {
    const notes = `${TEAM_HEADING}\n- №7 · LinkedIn — від 15 000 грн (змінила власниця)\n- №30 · Власний рядок\nКолишній №9 без номера`;
    const t = setup({ facts: [fact()], notes, reading: reading({ kind: 'facts', question: null, reply: null, keep: [], forget: [30, 9] }) });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'забудь №30 і №9', mode: 'live' });
    // The reader saw the lines as they read now; №9 is ordinary text, not a fact.
    expect(t.reader.read.mock.calls[0][0].facts).toEqual([
      expect.objectContaining({ number: 7, scope: 'store', text: 'LinkedIn — від 15 000 грн (змінила власниця)' }),
      expect.objectContaining({ number: 30, scope: 'store', text: 'Власний рядок' }),
    ]);
    // №30 has no row: its line goes, nothing else to update.
    expect(t.notes.doc).toBe(`${TEAM_HEADING}\n- №7 · LinkedIn — від 15 000 грн (змінила власниця)\nКолишній №9 без номера`);
    expect(t.find('UPDATE team_facts SET removed_at = now(), updated_at = now()')).toHaveLength(0);
    expect(outcome.reply).toContain('🗑 Прибрав із нотаток агенції №30: «Власний рядок»');
    expect(outcome.reply).toContain('Факту №9 не знайшов.');
  });

  it('makes a lead\'s fact store-wide, but never one that names the lead', async () => {
    const lead = fact({ id: 'f8', number: 8, scope: 'contact', customer_id: CUST, text: 'LinkedIn — 12 000 грн на місяць.', question_customer_id: CUST });
    const t = setup({ facts: [lead], reading: reading({ kind: 'facts', question: null, reply: null, keep: [], rescope: [{ fact: 8, scope: 'store', text: null }] }) });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'зроби №8 для всіх', mode: 'live' });
    expect(t.find('UPDATE team_facts SET scope = $3')[0].params).toEqual(['f8', T, 'store', null, 'LinkedIn — 12 000 грн на місяць.']);
    expect(outcome.kept).toEqual([{ id: 'f8', number: 8, scope: 'store', text: 'LinkedIn — 12 000 грн на місяць.', moved: true }]);
    expect(outcome.reply).toContain('🔁 №8 тепер у нотатках агенції, для всіх клієнтів');
    expect(t.notes.doc).toBe(`${TEAM_HEADING}\n- №8 · LinkedIn — 12 000 грн на місяць.`);

    const naming = setup({
      facts: [{ ...lead, text: 'Олені — 12 000 грн.' }],
      reading: reading({ kind: 'facts', question: null, reply: null, keep: [], rescope: [{ fact: 8, scope: 'store', text: null }] }),
    });
    const refused = await naming.service.answerFromTeam({ tenantId: T, text: 'зроби №8 для всіх', mode: 'live' });
    expect(naming.find('UPDATE team_facts SET scope')).toHaveLength(0);
    expect(refused.reply).toContain('згадує клієнта, тому для всіх його не зробив');
  });

  it('narrows a store fact to the lead of the question it came from', async () => {
    const t = setup({
      facts: [fact({ question_number: 12, question_customer_id: CUST })],
      customer: { id: CUST, username: 'olena.cafe', full_name: 'Олена' },
      reading: reading({ kind: 'facts', question: null, reply: null, keep: [], rescope: [{ fact: 7, scope: 'contact', text: null }] }),
    });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: '№7 тільки для неї', mode: 'live' });
    expect(t.find('UPDATE team_facts SET scope = $3')[0].params).toEqual(['f7', T, 'contact', CUST, 'Ведення LinkedIn — від 14 000 грн на місяць.']);
    expect(outcome.reply).toContain('🔁 Факт №7 тепер тільки для цього клієнта (Олена @olena.cafe)');
    // It left the notes: it's the lead's now.
    expect(t.notes.doc).toBeNull();
  });

  it("«я сам відповім»: the question is the team's and the chat goes to a manager, with nothing to pass on", async () => {
    const t = setup({ open: [question()], reading: reading({ kind: 'taken', reply: null, keep: [] }) });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'я сам їй напишу', mode: 'live' });
    expect(outcome).toMatchObject({ action: 'taken', relayConversationId: null });
    expect(outcome.reply).toBe('👤 Олена @olena.cafe: чат ваш, AI-агент у ньому не відповідає. https://platform.directmate.app/conversations/c1');
    const [toManager] = t.find('UPDATE conversations SET status = $3, needs_handoff = true');
    expect(toManager.params).toEqual([CONV, T, 'human_in_control', 'team_question_taken', 'active']);
    expect(t.find('UPDATE conversations c SET reply_due_at')).toHaveLength(0);
  });

  it('lists what it remembers for every client, with the numbers', async () => {
    const t = setup({
      facts: [fact(), fact({ id: 'f3', number: 3, text: 'З Дніпром не працюємо.' }), fact({ id: 'f8', number: 8, scope: 'contact', customer_id: CUST })],
      reading: reading({ kind: 'list', question: null, reply: null, keep: [] }),
    });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: "покажи, що пам'ятаєш", mode: 'live' });
    expect(outcome.action).toBe('listed');
    expect(outcome.reply).toBe(
      [
        '📋 Відповіді команди в нотатках агенції:',
        '№3 «З Дніпром не працюємо.»',
        '№7 «Ведення LinkedIn — від 14 000 грн на місяць.»',
        '',
        'Ще для окремих клієнтів: 1.',
        '',
        "Прибрати: /answer забудь №… · Додати: /answer запам'ятай для всіх: …",
        'Нотатки цілком: Налаштування → Знання й тон.',
      ].join('\n'),
    );
  });

  it('asks back about what it cannot place, and says so when the reading fails: nothing sent or kept', async () => {
    const unclear = setup({ open: [question()], reading: reading({ kind: 'unclear', question: null, reply: null, keep: [] }) });
    const asked = await unclear.service.answerFromTeam({ tenantId: T, text: 'хм', mode: 'live' });
    expect(asked.action).toBe('asked_back');
    expect(asked.reply).toContain('🤔 Не зрозумів');
    expect(asked.reply).toContain('№12 · Олена @olena.cafe');
    const failed = setup({ open: [question()], reading: null });
    expect(await failed.service.answerFromTeam({ tenantId: T, text: 'так', mode: 'live' })).toMatchObject({ action: 'failed', reply: READ_FAILED_TEXT });
    for (const t of [unclear, failed]) {
      expect(t.find('UPDATE')).toHaveLength(0);
      expect(t.find('INSERT')).toHaveLength(0);
    }
  });

  it('never throws: an error part-way through asks the team to check before sending it again', async () => {
    const t = setup({ open: [question()] });
    t.dataSource.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO team_facts')) throw new Error('db down');
      if (sql.includes("q.status = 'open' AND q.mode = $2")) return [question()];
      if (sql.includes('SELECT max(created_at)')) return [{ open: true }];
      if (sql.trim().startsWith('UPDATE')) return [[{ id: 'x' }], 1];
      return [];
    });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'так', mode: 'live' });
    expect(outcome).toMatchObject({ action: 'failed', reply: expect.stringContaining('Перевірте розмову в адмінці') });
  });

  it("past Instagram's window: not sent, the question expires and the chat goes to a manager; what it said is kept", async () => {
    const t = setup({ open: [question()], windowOpen: false });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'так, від 14 000', mode: 'live' });
    expect(outcome).toMatchObject({ action: 'late', relayConversationId: null });
    expect(outcome.reply).toContain('⌛ Олена @olena.cafe: відповідь не надіслано.');
    expect(t.find("UPDATE team_questions SET status = 'expired'")).toHaveLength(1);
    expect(t.find('UPDATE conversations SET status = $3, needs_handoff = true')[0].params).toContain('team_question_expired');
    expect(t.find("UPDATE team_questions SET status = 'answered'")).toHaveLength(0);
    expect(outcome.kept).toHaveLength(1);
  });

  it('keeps the answer for when the contact writes again while a manager has the chat', async () => {
    const t = setup({ open: [question()], rearmed: false });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'так', mode: 'live' });
    expect(outcome).toMatchObject({ action: 'answered', relayConversationId: null });
    expect(outcome.reply).toContain('Чат зараз веде менеджер');
  });

  it("doesn't send an answer twice: a question already passed on, taken or expired keeps only the facts", async () => {
    const relayed = setup({ byId: question({ status: 'answered', relayed_at: new Date() }) });
    const outcome = await relayed.service.answerFromTeam({ tenantId: T, text: 'так', mode: 'live', questionId: 'q12' });
    expect(outcome.reply).toContain('ℹ️ Відповідь на питання №12 уже передано клієнту.');
    expect(relayed.find("UPDATE team_questions SET status = 'answered'")).toHaveLength(0);
    expect(outcome.kept).toHaveLength(1);

    const taken = setup({ byId: question({ status: 'taken' }) });
    expect((await taken.service.answerFromTeam({ tenantId: T, text: 'так', mode: 'live', questionId: 'q12' })).reply).toContain('уже закрито');
  });

  it('in demo mode the caller runs the follow-up turn: nothing is re-armed, and only that conversation\'s question counts', async () => {
    const other = question({ id: 'q20', number: 20, conversation_id: 'c-other', mode: 'demo' });
    const mine = question({ mode: 'demo' });
    const t = setup({ open: [other, mine] });
    const outcome = await t.service.answerFromTeam({ tenantId: T, text: 'так', mode: 'demo', conversationId: CONV });
    expect(outcome).toMatchObject({ action: 'answered', relayConversationId: CONV, question: { number: 12 } });
    expect(t.find('UPDATE conversations c SET reply_due_at')).toHaveLength(0);
    expect(t.queries.find((q) => q.sql.includes("q.status = 'open' AND q.mode = $2"))?.params).toEqual([T, 'demo']);
    expect(t.reader.read.mock.calls[0][0].open.map((q) => q.number)).toEqual([12]);
  });
});

describe('TeamQuestionsService: no answer', () => {
  it('reminds once at 20 hours, as a reply to the question, and a reply to the reminder pins it too', async () => {
    const lastSaid = new Date(Date.now() - 20.2 * 3_600_000);
    const t = setup({ reminders: [{ ...question(), last_said: lastSaid }] });
    expect(await t.service.checkOpen()).toEqual({ resent: 0, remindedEarly: 0, reminded: 1, expired: 0 });
    const [claim] = t.find('UPDATE team_questions q SET reminded_at');
    expect(claim.params).toEqual([20, 24]);
    expect(claim.sql).toContain("q.status = 'open' AND q.mode = 'live' AND q.reminded_at IS NULL");
    expect(t.telegram.replyIn).toHaveBeenCalledWith([{ chatId: '111', messageId: 501 }], expect.stringContaining('⏰ Лишилося 4 год, щоб відповісти клієнту (№12)'));
    expect(t.find('UPDATE team_questions SET telegram_messages')[0].params).toEqual(['q12', JSON.stringify([{ chatId: '111', messageId: 888 }])]);
  });

  it('reminds once an hour after a live question, while the contact has had nothing (3f), as a reply to the question', async () => {
    const t = setup({ earlyReminders: [question()] });
    expect((await t.service.checkOpen()).remindedEarly).toBe(1);
    const [claim] = t.find('UPDATE team_questions q SET early_reminded_at');
    expect(claim.params).toEqual([60, 20]);
    expect(claim.sql).toContain("q.status = 'open' AND q.mode = 'live' AND q.early_reminded_at IS NULL AND q.reminded_at IS NULL");
    expect(claim.sql).toContain('q.asked_at <= now() - make_interval(mins => $1)');
    expect(t.telegram.replyIn).toHaveBeenCalledWith(
      [{ chatId: '111', messageId: 501 }],
      expect.stringContaining('⏰ Клієнт чекає вже годину (№12)'),
    );
    expect(t.find('UPDATE team_questions SET telegram_messages')[0].params).toEqual(['q12', JSON.stringify([{ chatId: '111', messageId: 888 }])]);
    // It replies to the question, which Telegram shows above it: the contact's words aren't repeated.
    expect(t.telegram.replyIn.mock.calls[0][1]).not.toContain('«');
    // A question no chat got carries the contact's words too.
    const undelivered = setup({ earlyReminders: [question({ telegram_messages: [] })] });
    await undelivered.service.checkOpen();
    expect(undelivered.telegram.postToTenant).toHaveBeenCalledWith(T, expect.stringContaining('Клієнт: Олена @olena.cafe\n«'));
  });

  it('repeats a question that never reached the chats in its reminder', async () => {
    const t = setup({ reminders: [{ ...question({ telegram_messages: [] }), last_said: new Date(Date.now() - 20 * 3_600_000) }] });
    await t.service.checkOpen();
    expect(t.telegram.postToTenant).toHaveBeenCalledWith(T, expect.stringContaining('Клієнт: Олена @olena.cafe\n«'));
  });

  it('expires at 24 hours: a live question hands the chat to a manager and tells the team; a demo one only closes', async () => {
    const t = setup({ expiries: [question(), question({ id: 'q30', number: 30, mode: 'demo', conversation_id: 'c-demo' })] });
    expect((await t.service.checkOpen()).expired).toBe(2);
    expect(t.find("UPDATE team_questions q SET status = 'expired'")[0].params).toEqual([24]);
    const handed = t.find('UPDATE conversations SET status = $3, needs_handoff = true');
    expect(handed.map((q) => q.params[0])).toEqual([CONV]);
    expect(t.telegram.replyIn).toHaveBeenCalledWith([{ chatId: '111', messageId: 501 }], expect.stringContaining('⌛ Питання закрито без відповіді (№12)'));
    expect(t.telegram.replyIn).toHaveBeenCalledTimes(1);
  });

  it('sends again a live question that reached no chat, only with a bot token', async () => {
    const t = setup({ undelivered: [question({ telegram_messages: [] })] });
    expect((await t.service.checkOpen()).resent).toBe(1);
    expect(t.telegram.postToTenant).toHaveBeenCalledWith(T, expect.stringContaining('❓ AI-агенту потрібна відповідь (№12)'));
    const tokenless = setup({ undelivered: [question({ telegram_messages: [] })], configured: false });
    expect((await tokenless.service.checkOpen()).resent).toBe(0);
  });

  it("sends again a client's message that reached no chat, marked late, and reports what still doesn't go", async () => {
    const at = new Date(Date.now() - 40 * 60_000);
    const notice = {
      id: 'n1', tenant_id: T, conversation_id: CONV, text: 'Просить змінити обкладинку.', contact_words: 'Замініть обкладинку',
      created_at: at, full_name: 'Олена', username: 'olena.cafe',
    };
    const t = setup({ undeliveredNotices: [notice] });
    expect((await t.service.checkOpen()).resent).toBe(1);
    expect(t.telegram.postToTenant).toHaveBeenCalledWith(T, expect.stringMatching(/^⏰ Надіслано із запізненням[^\n]*\n📌 Клієнт пише: Олена @olena\.cafe\nПросить змінити обкладинку\./));
    expect(t.find('UPDATE team_notices SET telegram_messages')).toHaveLength(1);
    expect(t.alerts.undelivered).not.toHaveBeenCalled();

    const down = setup({ undeliveredNotices: [notice] });
    down.telegram.postToTenant.mockResolvedValue([]);
    expect((await down.service.checkOpen()).resent).toBe(0);
    expect(down.alerts.undelivered).toHaveBeenCalledWith({ tenantId: T, what: 'Повідомлення клієнта для команди', since: at });
  });

  it('runs every 10 minutes only with the worker on, never twice at once', async () => {
    const off = setup({ workerEnabled: false });
    await off.service.tick();
    expect(off.queries).toHaveLength(0);
    const on = setup();
    await Promise.all([on.service.tick(), on.service.tick()]);
    expect(on.find('UPDATE team_questions q SET reminded_at')).toHaveLength(1);
  });
});

describe('TeamQuestionsService: the admin', () => {
  it("lists the leads' facts with whom they are for, and removes one only inside the store (store-wide ones are notes lines)", async () => {
    const keptAt = new Date('2026-12-05T10:00:00Z');
    const t = setup({
      listed: [
        { id: 'f8', number: 8, scope: 'contact', text: 'Зйомка в четвер.', kept_at: keptAt, customer_id: CUST, username: 'olena.cafe', full_name: 'Олена', question_number: 12 },
      ],
    });
    expect(await t.service.facts(T)).toEqual([
      { id: 'f8', number: 8, scope: 'contact', text: 'Зйомка в четвер.', keptAt, contact: { id: CUST, username: 'olena.cafe', fullName: 'Олена' }, question: 12 },
    ]);
    expect(t.queries[0].params).toEqual([T]);
    expect(t.queries[0].sql).toContain("f.scope = 'contact'");
    expect(await t.service.removeFact(T, 'f8')).toBe(true);
    expect(t.queries.at(-1)?.params).toEqual(['f8', T]);
    expect(t.queries.at(-1)?.sql).toContain("scope = 'contact'");
    expect(await setup({ removed: false }).service.removeFact('t2', 'f8')).toBe(false);
  });

  it("drops a test's facts: the rows, and a store-wide one's line in the notes", async () => {
    const t = setup({ facts: [fact(), fact({ id: 'f8', number: 8, scope: 'contact', customer_id: CUST })], notes: `# Як працюємо\n- За договором\n\n${TEAM_HEADING}\n- №7 · Сім` });
    await t.service.dropFacts(T, ['f7', 'f8']);
    expect(t.find('DELETE FROM team_facts')[0].params).toEqual([T, ['f7', 'f8']]);
    expect(t.notes.doc).toBe('# Як працюємо\n- За договором');
    await t.service.dropFacts(T, []);
    expect(t.find('DELETE FROM team_facts')).toHaveLength(1);
  });
});
