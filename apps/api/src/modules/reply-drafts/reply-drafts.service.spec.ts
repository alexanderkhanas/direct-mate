import { ReplyDraftsService, type DraftInput } from './reply-drafts.service';
import { feedbackAnswer, MAX_REWORKS, reminderText, reworkQuestion, tapToast } from './reply-drafts-text';

const T = 't1';
const CONV = 'c1';
const ID = '11111111-1111-1111-1111-111111111111';
const OLD = '22222222-2222-2222-2222-222222222222';

/** A draft's row as the service reads it back. */
function row(over: Record<string, unknown> = {}) {
  return {
    id: ID,
    tenant_id: T,
    conversation_id: CONV,
    customer_id: 'u1',
    mode: 'live',
    status: 'pending',
    contact_words: 'Скільки коштує тікток?',
    reply_text: 'Вітаю! Вартість залежить від задачі.',
    extras: [],
    round: 0,
    send_not_before: null,
    approved_by: null,
    telegram_messages: [{ chatId: '111', messageId: 700 }],
    ...over,
  };
}

/**
 * The service against a fake database: each statement is answered by what the test says that UPDATE or SELECT
 * returns, and recorded with its parameters.
 */
function setup(opts: {
  /** The draft a tap, a reply or a claim finds. */
  found?: Record<string, unknown> | null;
  /** Rows the guarded UPDATEs return: none means the guard refused. */
  approved?: Record<string, unknown> | null;
  skipped?: Record<string, unknown> | null;
  reworked?: Record<string, unknown> | null;
  claimed?: Record<string, unknown> | null;
  delivered?: Record<string, unknown> | null;
  closed?: Array<Record<string, unknown>>;
  /** `create`: the open drafts it closes, and whether the draft a rework replaces still waits for it. */
  open?: Array<Record<string, unknown>>;
  reworkWaits?: boolean;
  next?: Record<string, unknown> | null;
  why?: Record<string, unknown> | null;
  chain?: Array<Record<string, unknown>>;
  stores?: string[];
  chats?: string[];
  workerEnabled?: boolean;
  reminders?: Array<Record<string, unknown>>;
  lateReminders?: Array<Record<string, unknown>>;
  expired?: Array<Record<string, unknown>>;
  stuck?: Array<Record<string, unknown>>;
  undelivered?: Array<Record<string, unknown>>;
  outside?: Array<{ tenant_id: string; operating_mode: string }>;
  /** What the draft's row reads once its card is posted: a draft that closed while the card was on its way. */
  afterPost?: Record<string, unknown>;
  rearmed?: number;
  /** Feedback on the conversation's earlier drafts, newest first, as the query returns it. */
  earlier?: Array<{ feedback: string }>;
} = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const returning = (rows: Array<Record<string, unknown>> | Record<string, unknown> | null | undefined) => {
    const list = rows ? (Array.isArray(rows) ? rows : [rows]) : [];
    return [list, list.length];
  };
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    queries.push({ sql: s, params });
    if (s.startsWith("SELECT id FROM reply_drafts WHERE id = $1 AND tenant_id = $2 AND status = 'rework'")) {
      return opts.reworkWaits === false ? [] : [{ id: params[0] }];
    }
    if (s.startsWith('WITH open AS')) return returning(opts.open ?? []);
    if (s.startsWith('INSERT INTO reply_drafts')) return [{ id: ID, round: params[9], send_not_before: null }];
    if (s.startsWith('WITH RECURSIVE chain')) return opts.chain ?? [];
    if (s.startsWith('UPDATE reply_drafts d SET telegram_messages = d.telegram_messages ||')) return returning(opts.afterPost ?? row());
    if (s.startsWith('UPDATE conversations c SET reply_due_at = now() WHERE c.reply_due_at IS NULL')) {
      return returning(Array.from({ length: opts.rearmed ?? 0 }, (_, i) => ({ id: `c${i}` })));
    }
    if (s.startsWith("UPDATE reply_drafts d SET status = 'sending'")) return returning(opts.claimed);
    if (s.startsWith('UPDATE reply_drafts d SET status = $3')) return returning(opts.delivered === undefined ? row({ status: params[2] }) : opts.delivered);
    if (s.startsWith("UPDATE reply_drafts d SET status = 'replaced', close_reason = 'no_reply'")) return returning(row({ status: 'replaced' }));
    if (s.startsWith("UPDATE reply_drafts d SET status = 'approved'")) return returning(opts.approved === undefined ? row({ status: 'approved', approved_by: params[1], waits: false }) : opts.approved);
    if (s.startsWith("UPDATE reply_drafts d SET status = 'skipped'")) {
      return returning(opts.skipped === undefined ? row({ status: 'skipped', turn_started_at: new Date('2026-12-10T12:00:00Z') }) : opts.skipped);
    }
    if (s.startsWith("UPDATE reply_drafts d SET status = 'rework'")) return returning(opts.reworked === undefined ? row({ status: 'rework' }) : opts.reworked);
    if (s.startsWith("UPDATE reply_drafts d SET status = 'expired'")) return returning(opts.expired ?? []);
    if (s.startsWith("UPDATE reply_drafts d SET status = 'failed'")) return returning(opts.stuck ?? []);
    if (s.startsWith('UPDATE reply_drafts d SET reminded_at')) return returning(opts.reminders ?? []);
    if (s.startsWith('UPDATE reply_drafts d SET late_reminded_at')) return returning(opts.lateReminders ?? []);
    // The generic close: stale or cancelled, with its reason.
    if (s.startsWith('UPDATE reply_drafts d SET status = $')) return returning(opts.closed ?? [row()]);
    if (s.startsWith('SELECT d.id, d.status, d.send_not_before')) return opts.next ? [opts.next] : [];
    if (s.startsWith('SELECT d.status, EXISTS')) return opts.why ? [opts.why] : [];
    if (s.startsWith('SELECT DISTINCT d.tenant_id, sc.operating_mode')) return opts.outside ?? [];
    if (s.includes("d.telegram_messages = '[]'::jsonb AND d.created_at <")) return opts.undelivered ?? [];
    if (s.includes('FROM reply_drafts d WHERE d.tenant_id = ANY($1::uuid[])')) return opts.found ? [opts.found] : [];
    if (s.includes('FROM reply_drafts d WHERE d.id = $1')) return opts.found === undefined ? [row()] : opts.found ? [opts.found] : [];
    if (s.startsWith('SELECT full_name, username FROM customers')) return [{ full_name: 'Олена', username: 'olena.cafe' }];
    if (s.startsWith('SELECT timezone FROM tenants')) return [{ timezone: 'Europe/Kyiv' }];
    if (s.startsWith('SELECT feedback FROM reply_drafts')) return opts.earlier ?? [];
    return [[], 0];
  });
  const dataSource = { query, transaction: jest.fn(async (work: (m: { query: typeof query }) => unknown) => work({ query })) };
  const telegram = {
    onCallback: jest.fn(),
    onReply: jest.fn(),
    configured: jest.fn(() => true),
    chatIdsFor: jest.fn(async (_tenantId: string) => opts.chats ?? ['111']),
    tenantsOfChat: jest.fn(async (_chatId: string) => (opts.stores ?? [T]).map((tenantId) => ({ tenantId, agentProfile: 'agency' }))),
    postToTenant: jest.fn(async (_tenantId: string, _text: string, _buttons?: unknown) => [{ chatId: '111', messageId: 800 }]),
    replyIn: jest.fn(async (_messages: unknown[], _text: string, _buttons?: unknown) => [{ chatId: '111', messageId: 801 }]),
    askInReply: jest.fn(async (_message: unknown, _question: unknown, _person: unknown): Promise<{ chatId: string; messageId: number } | null> => ({ chatId: '111', messageId: 802 })),
    editMessages: jest.fn(async (_messages: unknown[], _text: string, _buttons?: unknown) => undefined),
  };
  const values: Record<string, unknown> = { 'admin.baseUrl': 'https://platform.directmate.app/', 'replyDrafts.workerEnabled': opts.workerEnabled ?? true };
  const service = new ReplyDraftsService(dataSource as never, telegram as never, { get: (key: string) => values[key] } as never);
  const find = (prefix: string) => queries.filter((q) => q.sql.startsWith(prefix));
  /** The last line of the text a card was rewritten with, before the link. */
  const cardLine = (call = 0) => String(telegram.editMessages.mock.calls[call][1]).split('\n').slice(-2)[0];
  return { service, queries, telegram, find, cardLine };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
};

const INPUT: DraftInput = {
  tenantId: T,
  conversationId: CONV,
  customerId: 'u1',
  mode: 'live',
  traceId: 'tr1',
  turnStartedAt: new Date('2026-12-10T12:00:00Z'),
  contactWords: 'Скільки коштує тікток?',
  reply: 'Вітаю! Вартість залежить від задачі.',
  extras: ['Разом із відповіддю команда отримає заявку.'],
  outcome: { reply: 'Вітаю! Вартість залежить від задачі.' },
  delaySeconds: 300,
};

describe('ReplyDraftsService: keeping a held reply', () => {
  it('registers the taps under its cards and the replies to them with Telegram', () => {
    const t = setup();
    t.service.onModuleInit();
    expect(t.telegram.onCallback).toHaveBeenCalledWith('rd', expect.any(Function));
    expect(t.telegram.onReply).toHaveBeenCalledWith(expect.any(Function));
  });

  it("records the draft and posts its card with the three buttons to the store's chats", async () => {
    const t = setup();
    const draft = await t.service.create(INPUT);
    await flush();
    expect(draft).toMatchObject({ id: ID, round: 0 });
    expect(draft?.card).toContain('📝 Чернетка відповіді · Олена @olena.cafe');
    expect(draft?.card).toContain('https://platform.directmate.app/conversations/c1');
    const insert = t.find('INSERT INTO reply_drafts')[0];
    expect(insert.params.slice(0, 7)).toEqual([T, CONV, 'u1', 'live', 'Скільки коштує тікток?', 'Вітаю! Вартість залежить від задачі.', JSON.stringify(INPUT.extras)]);
    // The reply's earliest send time: the contact's first unanswered message plus the drawn delay.
    expect(insert.params[12]).toBe(300);
    expect(insert.sql).toContain("a.role IN ('assistant', 'manager')");
    expect(t.telegram.postToTenant).toHaveBeenCalledWith(T, draft?.card, [
      [{ text: '✅ Надіслати', data: `rd:a:${ID}` }, { text: '✏️ Переробити', data: `rd:r:${ID}` }],
      [{ text: '🚫 Не надсилати', data: `rd:x:${ID}` }],
    ]);
    // Where the card went, so a tap, a reply and an edit can find it.
    expect(t.find('UPDATE reply_drafts d SET telegram_messages = d.telegram_messages ||')[0].params).toEqual([ID, JSON.stringify([{ chatId: '111', messageId: 800 }])]);
    // Still waiting: the card keeps its buttons.
    expect(t.telegram.editMessages).not.toHaveBeenCalled();
  });

  it('keeps a reminder as one (stage 7): its card says so, in every state it is rewritten to', async () => {
    const t = setup();
    const quietSince = new Date('2026-12-10T08:02:00Z');
    const draft = await t.service.create({ ...INPUT, contactWords: '', delaySeconds: null, quietSince });
    await flush();
    expect(t.find('INSERT INTO reply_drafts')[0].params[14]).toEqual(quietSince);
    expect(draft?.card.startsWith('🔔 Нагадування · Олена @olena.cafe\n\nКлієнт не відповідає з ')).toBe(true);
    expect(draft?.card).toContain('AI-агент нагадає:');
    // A reply's draft has none.
    const reply = setup();
    await reply.service.create(INPUT);
    expect(reply.find('INSERT INTO reply_drafts')[0].params[14]).toBeNull();
  });

  it('rewrites a card that arrived after its draft closed, so it never offers buttons for a dead draft', async () => {
    const t = setup({ afterPost: { ...row({ status: 'stale' }), close_reason: 'contact_wrote' } });
    await t.service.create(INPUT);
    await flush();
    expect(t.cardLine()).toBe('↩️ Клієнт написав ще: готую нову чернетку.');
    expect(t.telegram.editMessages.mock.calls[0][2]).toBeUndefined();
  });

  it('replaces the draft a rework is for: the next variant, under the old card, at the time first promised', async () => {
    const promised = new Date('2026-12-10T12:07:00Z');
    const t = setup({ open: [row({ id: OLD, status: 'replaced', was: 'rework', round: 1, send_not_before: promised, telegram_messages: [{ chatId: '111', messageId: 650 }] })] });
    const draft = await t.service.create({ ...INPUT, replacesId: OLD });
    await flush();
    expect(draft?.round).toBe(2);
    expect(draft?.card).toContain('варіант 3');
    const insert = t.find('INSERT INTO reply_drafts')[0];
    expect(insert.params[8]).toBe(OLD);
    expect(insert.params[11]).toBe(promised);
    expect(t.telegram.replyIn).toHaveBeenCalledWith([{ chatId: '111', messageId: 650 }], draft?.card, expect.any(Array));
    expect(t.telegram.postToTenant).not.toHaveBeenCalled();
    expect(t.cardLine()).toBe('✏️ Замінено новою чернеткою ↓');
  });

  it('closes another draft still open in the conversation as stale: the contact wrote again', async () => {
    const t = setup({ open: [row({ id: OLD, status: 'stale', was: 'pending' })] });
    await t.service.create(INPUT);
    await flush();
    expect(t.find('WITH open AS')[0].params).toEqual([CONV, null]);
    expect(t.cardLine()).toBe('↩️ Клієнт написав ще: готую нову чернетку.');
    expect(t.telegram.postToTenant).toHaveBeenCalled();
  });

  it('keeps nothing when the draft a rework is for no longer waits for it', async () => {
    const t = setup({ reworkWaits: false });
    expect(await t.service.create({ ...INPUT, replacesId: OLD })).toBeNull();
    expect(t.find('INSERT INTO reply_drafts')).toHaveLength(0);
    expect(t.telegram.postToTenant).not.toHaveBeenCalled();
  });

  it('only records a demo draft (the simulator): nothing goes to Telegram', async () => {
    const t = setup();
    const draft = await t.service.create({ ...INPUT, mode: 'demo' });
    await flush();
    expect(draft?.card).toContain('AI-агент відповість:');
    expect(t.telegram.postToTenant).not.toHaveBeenCalled();
    expect(t.telegram.editMessages).not.toHaveBeenCalled();
  });

  it("gives a rework its draft and everything the team said about the reply, oldest first, scoped to the store", async () => {
    const t = setup({
      chain: [
        { id: 'd0', round: 0, feedback: 'без ціни', reply_text: 'Перша' },
        { id: 'd1', round: 1, feedback: '  і коротше ', reply_text: 'Друга' },
      ],
    });
    expect(await t.service.revision(T, ID)).toEqual({ reply: 'Друга', feedback: ['без ціни', 'і коротше'], round: 1, chain: ['d0', 'd1'] });
    expect(t.find('WITH RECURSIVE chain')[0].params).toEqual([ID, T]);
    expect(await setup({ chain: [] }).service.revision(T, ID)).toBeNull();
  });
});

describe('ReplyDraftsService: what a conversation needs next', () => {
  const state = (over: Record<string, unknown>) => ({ id: ID, status: 'pending', send_not_before: null, due: true, newer: false, answered: false, ...over });

  it('runs an ordinary turn when nothing is held', async () => {
    expect(await setup().service.next(T, CONV)).toEqual({ do: 'run' });
  });

  it('leaves a waiting draft alone when nothing new happened', async () => {
    expect(await setup({ next: state({}) }).service.next(T, CONV)).toEqual({ do: 'idle' });
  });

  it('sends an approved draft once its time has come, and waits for it until then', async () => {
    expect(await setup({ next: state({ status: 'approved' }) }).service.next(T, CONV)).toEqual({ do: 'send', draftId: ID });
    const at = new Date('2026-12-10T12:07:00Z');
    expect(await setup({ next: state({ status: 'approved', due: false, send_not_before: at }) }).service.next(T, CONV)).toEqual({ do: 'wait', until: at });
  });

  it('runs the rework the team asked for, new messages and all', async () => {
    expect(await setup({ next: state({ status: 'rework', newer: true }) }).service.next(T, CONV)).toEqual({ do: 'revise', draftId: ID });
  });

  it('closes a draft the contact wrote after, or the team answered a question after, and runs a new turn', async () => {
    const wrote = setup({ next: state({ status: 'approved', newer: true }) });
    expect(await wrote.service.next(T, CONV)).toEqual({ do: 'run' });
    expect(wrote.find('UPDATE reply_drafts d SET status = $')[0].params).toEqual([ID, T, 'stale', 'contact_wrote']);
    const answered = setup({ next: state({ answered: true }) });
    expect(await answered.service.next(T, CONV)).toEqual({ do: 'run' });
    expect(answered.find('UPDATE reply_drafts d SET status = $')[0].params).toEqual([ID, T, 'stale', 'team_answered']);
    await flush();
    expect(answered.cardLine()).toContain('Команда відповіла на питання AI-агента');
  });

  it("knows a team answer the draft doesn't carry by the questions it passes on, not by when it was drafted", async () => {
    const t = setup({ next: state({}) });
    await t.service.next(T, CONV);
    const sql = t.find('SELECT d.id, d.status, d.send_not_before')[0].sql;
    // An answer may land while the turn that drafted the reply was still running: it is older than the draft and
    // still not in it.
    expect(sql).toContain("q.status = 'answered' AND q.relayed_at IS NULL AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(");
    expect(sql).toContain("WHERE r ->> 'id' = q.id::text");
    expect(sql).not.toContain('q.answered_at > d.created_at');
  });

  it('starts nothing while a send is under way', async () => {
    const step = await setup({ next: state({ status: 'sending' }) }).service.next(T, CONV);
    expect(step.do).toBe('wait');
  });
});

describe('ReplyDraftsService: the taps', () => {
  const tap = { messageId: 700, by: 'Оля', userId: 5, text: null };

  it('approves a waiting draft: it goes at once when no delay is left, and the card says who approved', async () => {
    const t = setup();
    expect(await t.service.onTap(`rd:a:${ID}`, '111', tap)).toEqual({ toast: tapToast.approved });
    const update = t.find("UPDATE reply_drafts d SET status = 'approved'")[0];
    expect(update.params).toEqual([ID, 'Оля']);
    // Refused once the contact wrote again, or the store left hybrid mode.
    expect(update.sql).toContain("d.status = 'pending' AND NOT EXISTS (SELECT 1 FROM messages m");
    expect(update.sql).toContain("sc.operating_mode = 'hybrid'");
    expect(t.find('UPDATE conversations SET reply_due_at = greatest(now(), $2::timestamptz)')[0].params[0]).toBe(CONV);
    expect(t.cardLine()).toBe('✅ Схвалено (Оля) · надсилаю');
    expect(t.telegram.editMessages.mock.calls[0][2]).toBeUndefined();
  });

  it("holds an approved reply until the store's delay has passed: the card says when, and keeps «Не надсилати»", async () => {
    const at = new Date('2026-12-10T12:32:00Z');
    const t = setup({ approved: row({ status: 'approved', approved_by: 'Оля', send_not_before: at, waits: true }) });
    await t.service.onTap(`rd:a:${ID}`, '111', tap);
    expect(t.find('UPDATE conversations SET reply_due_at = greatest')[0].params).toEqual([CONV, at]);
    expect(t.cardLine()).toBe('✅ Схвалено (Оля) · надішлю о 14:32');
    expect(t.telegram.editMessages.mock.calls[0][2]).toEqual([[{ text: '🚫 Не надсилати', data: `rd:x:${ID}` }]]);
  });

  it('says why a tap did nothing: approved already, sent, the contact wrote again', async () => {
    const again = setup({ approved: null, why: { status: 'approved', newer: false, hybrid: true } });
    expect(await again.service.onTap(`rd:a:${ID}`, '111', tap)).toEqual({ toast: tapToast.alreadyApproved });
    const sent = setup({ approved: null, why: { status: 'sent', newer: false, hybrid: true } });
    expect(await sent.service.onTap(`rd:a:${ID}`, '111', tap)).toEqual({ toast: tapToast.alreadySent });
    const wrote = setup({ approved: null, why: { status: 'pending', newer: true, hybrid: true } });
    expect(await wrote.service.onTap(`rd:a:${ID}`, '111', tap)).toEqual({ toast: tapToast.contactWrote });
    expect(again.telegram.editMessages).not.toHaveBeenCalled();
  });

  it('cancels what is held when the store is no longer in hybrid mode', async () => {
    const t = setup({ approved: null, why: { status: 'pending', newer: false, hybrid: false } });
    expect(await t.service.onTap(`rd:a:${ID}`, '111', tap)).toEqual({ toast: tapToast.notHybrid });
    expect(t.find('UPDATE reply_drafts d SET status = $')[0].params).toEqual([T, 'cancelled', 'mode']);
  });

  it("«Не надсилати» closes the draft and clears the timer its approval set, unless the contact wrote since", async () => {
    const t = setup();
    expect(await t.service.onTap(`rd:x:${ID}`, '111', tap)).toEqual({ toast: tapToast.skipped });
    expect(t.find("UPDATE reply_drafts d SET status = 'skipped'")[0].sql).toContain("d.status IN ('pending', 'approved', 'rework')");
    const timer = t.find('UPDATE conversations c SET reply_due_at = NULL')[0];
    expect(timer.params).toEqual([CONV, new Date('2026-12-10T12:00:00Z')]);
    expect(timer.sql).toContain("m.role = 'user' AND m.created_at > $2::timestamptz");
    // Nor when the team's answer still waits to be passed on: that turn must run.
    expect(timer.sql).toContain("q.status = 'answered' AND q.relayed_at IS NULL");
    expect(t.cardLine()).toBe('🚫 Не надіслано (Оля). AI-агент відповість, коли клієнт напише знову.');
  });

  it('«Переробити» asks under the card what to change, and a reply to the question is feedback; the card stays', async () => {
    const t = setup();
    expect(await t.service.onTap(`rd:r:${ID}`, '111', tap)).toEqual({ toast: tapToast.whatToChange });
    expect(t.telegram.askInReply).toHaveBeenCalledWith({ chatId: '111', messageId: 700 }, reworkQuestion('Оля'), { id: 5, name: 'Оля' });
    // Kept with the reminders, where `onReply` looks a replied-to message up.
    const updates = t.queries.filter((q) => q.sql.startsWith('UPDATE'));
    expect(updates).toHaveLength(1);
    expect(updates[0].sql).toContain('UPDATE reply_drafts SET reminder_messages = reminder_messages ||');
    expect(updates[0].params).toEqual([ID, JSON.stringify([{ chatId: '111', messageId: 802 }])]);
    expect(t.telegram.editMessages).not.toHaveBeenCalled();
  });

  it('asks nobody by name when Telegram did not say who tapped', async () => {
    const t = setup();
    await t.service.onTap(`rd:r:${ID}`, '111', { ...tap, by: null });
    expect(t.telegram.askInReply).toHaveBeenCalledWith({ chatId: '111', messageId: 700 }, reworkQuestion(null), null);
  });

  it('«Переробити» asks nothing once the draft is closed, out of reworks, or tapped from a strange chat', async () => {
    const cases: Array<[Parameters<typeof setup>[0], unknown]> = [
      [{ found: row({ status: 'sent' }) }, { toast: tapToast.alreadySent }],
      [{ found: row({ status: 'rework' }) }, { toast: tapToast.reworking }],
      [{ found: row({ round: MAX_REWORKS }) }, { toast: feedbackAnswer.limit }],
      [{ chats: ['999'] }, null],
    ];
    for (const [opts, outcome] of cases) {
      const t = setup(opts);
      expect(await t.service.onTap(`rd:r:${ID}`, '111', tap)).toEqual(outcome);
      expect(t.telegram.askInReply).not.toHaveBeenCalled();
    }
  });

  it('says how to reply by hand when the question could not be posted', async () => {
    const t = setup();
    t.telegram.askInReply.mockResolvedValueOnce(null);
    expect(await t.service.onTap(`rd:r:${ID}`, '111', tap)).toEqual({ toast: tapToast.howToRework });
    expect(t.queries.some((q) => q.sql.startsWith('UPDATE'))).toBe(false);
  });

  it("ignores a tap from a chat the draft's store didn't connect, and one it can't read", async () => {
    const stranger = setup({ chats: ['999'] });
    expect(await stranger.service.onTap(`rd:a:${ID}`, '111', tap)).toBeNull();
    expect(stranger.queries.some((q) => q.sql.startsWith('UPDATE'))).toBe(false);
    expect(await setup().service.onTap('rd:a:not-a-draft', '111', tap)).toBeNull();
    expect(await setup({ found: null }).service.onTap(`rd:a:${ID}`, '111', tap)).toEqual({ toast: tapToast.gone });
  });
});

describe('ReplyDraftsService: the team says what to change', () => {
  const reply = { chatId: '111', messageId: 42, replyToMessageId: 700, text: '  коротше, і без ціни ', by: 'Оля' };

  it('takes a plain reply to the card (or its reminder) as feedback: the draft waits for its rework', async () => {
    const t = setup({ found: row() });
    expect(await t.service.onReply(reply)).toEqual({ answer: feedbackAnswer.accepted });
    const lookup = t.queries.find((q) => q.sql.includes('FROM reply_drafts d WHERE d.tenant_id = ANY($1::uuid[])'))!;
    expect(lookup.params).toEqual([[T], JSON.stringify([{ chatId: '111', messageId: 700 }])]);
    expect(lookup.sql).toContain('d.telegram_messages @> $2::jsonb OR d.reminder_messages @> $2::jsonb');
    expect(t.find("UPDATE reply_drafts d SET status = 'rework'")[0].params).toEqual([ID, 'коротше, і без ціни', 'Оля']);
    // The conversation's next turn writes the rework.
    expect(t.find('UPDATE conversations SET reply_due_at = now()')[0].params).toEqual([CONV]);
    expect(t.cardLine()).toBe('✏️ Переробляю за відгуком (Оля): «коротше, і без ціни»');
  });

  it('answers feedback that asks to remember it for good with where to change it for every conversation', async () => {
    const t = setup({ found: row() });
    const answer = await t.service.onReply({ ...reply, text: "без питань по стратегії, запам'ятай це" });
    expect(answer).toEqual({ answer: feedbackAnswer.rememberHere('https://platform.directmate.app/settings') });
    // The feedback itself is recorded as any other.
    expect(t.find("UPDATE reply_drafts d SET status = 'rework'")[0].params[1]).toBe("без питань по стратегії, запам'ятай це");
  });

  it("reads what the team said about the conversation's earlier drafts, newest ten, oldest first, the rework's own aside", async () => {
    const t = setup({ earlier: [{ feedback: ' третє ' }, { feedback: 'друге' }, { feedback: 'перше' }] });
    expect(await t.service.earlierFeedback(T, CONV, ['d0'])).toEqual(['перше', 'друге', 'третє']);
    const [lookup] = t.find('SELECT feedback FROM reply_drafts');
    expect(lookup.sql).toContain('NOT (id = ANY($3::uuid[]))');
    expect(lookup.sql).toContain('ORDER BY created_at DESC');
    expect(lookup.params).toEqual([T, CONV, ['d0'], 10]);
  });

  it("is nobody's when the replied-to message isn't a draft's, or the chat is no store's", async () => {
    expect(await setup({ found: null }).service.onReply(reply)).toBeNull();
    const stranger = setup({ stores: [] });
    expect(await stranger.service.onReply(reply)).toBeNull();
    expect(stranger.queries).toHaveLength(0);
  });

  it('answers a reply it can no longer use, and changes nothing', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [row({ status: 'rework' }), feedbackAnswer.reworking],
      [row({ status: 'sent' }), feedbackAnswer.sent],
      [row({ status: 'sending' }), feedbackAnswer.sent],
      [row({ status: 'stale' }), feedbackAnswer.gone],
      [row({ round: MAX_REWORKS }), feedbackAnswer.limit],
    ];
    for (const [found, answer] of cases) {
      const t = setup({ found });
      expect(await t.service.onReply(reply)).toEqual({ answer });
      expect(t.find("UPDATE reply_drafts d SET status = 'rework'")).toHaveLength(0);
    }
    // The guard refused: the draft closed between the read and the write.
    expect(await setup({ found: row(), reworked: null }).service.onReply(reply)).toEqual({ answer: feedbackAnswer.gone });
  });
});

describe('ReplyDraftsService: a draft closes', () => {
  it('goes stale when the contact writes again, but a rework under way reads the new message itself', async () => {
    const t = setup();
    await t.service.contactWrote(T, CONV);
    await flush();
    const update = t.find('UPDATE reply_drafts d SET status = $')[0];
    // By the contact: a message after the idle cut-off opens a new conversation, and the draft in the old one goes too.
    expect(update.sql).toContain("d.tenant_id = $2 AND d.status IN ('pending', 'approved') AND d.customer_id = (SELECT c.customer_id FROM conversations c WHERE c.id = $1 AND c.tenant_id = $2)");
    expect(update.sql).toContain('outcome = NULL');
    expect(update.params).toEqual([CONV, T, 'stale', 'contact_wrote']);
    expect(t.cardLine()).toBe('↩️ Клієнт написав ще: готую нову чернетку.');
  });

  it("is closed when its rework's turn was turned down, so it doesn't wait for a rework that never comes", async () => {
    const t = setup();
    await t.service.cancel(T, ID, 'manager');
    await flush();
    const update = t.find('UPDATE reply_drafts d SET status = $')[0];
    expect(update.sql).toContain("d.id = $1 AND d.tenant_id = $2 AND d.status IN ('pending', 'approved', 'rework')");
    expect(update.params).toEqual([ID, T, 'cancelled', 'manager']);
    expect(t.cardLine()).toBe('👤 Менеджер відповів у Direct: чернетку скасовано.');
  });

  it('is dropped when a manager writes in the Direct, a rework too', async () => {
    const t = setup();
    await t.service.managerWrote(T, CONV);
    await flush();
    const update = t.find('UPDATE reply_drafts d SET status = $')[0];
    expect(update.sql).toContain("d.status IN ('pending', 'approved', 'rework')");
    expect(update.params).toEqual([CONV, T, 'cancelled', 'manager']);
    expect(t.cardLine()).toBe('👤 Менеджер відповів у Direct: чернетку скасовано.');
  });

  it("is cancelled with every other draft of a store that is paused or leaves hybrid mode", async () => {
    const t = setup({ closed: [row(), row({ id: OLD })] });
    expect(await t.service.cancelForStore(T, 'paused')).toBe(2);
    await flush();
    expect(t.find('UPDATE reply_drafts d SET status = $')[0].params).toEqual([T, 'cancelled', 'paused']);
    expect(t.telegram.editMessages).toHaveBeenCalledTimes(2);
    expect(t.cardLine()).toBe('⏸ AI-агент на паузі: не надіслано.');
  });

  it('is claimed for sending by one caller only, once due and never after the contact wrote again', async () => {
    const t = setup({ claimed: { id: ID, mode: 'live', outcome: { reply: 'x' }, approved_by: 'Оля', round: 1, trace_id: 'tr0' } });
    expect(await t.service.claimForSend(T, ID)).toEqual({ id: ID, mode: 'live', outcome: { reply: 'x' }, approvedBy: 'Оля', round: 1, traceId: 'tr0' });
    const claim = t.find("UPDATE reply_drafts d SET status = 'sending'")[0];
    expect(claim.params).toEqual([ID, T]);
    expect(claim.sql).toContain("d.status = 'approved' AND (d.send_not_before IS NULL OR d.send_not_before <= now()) AND NOT EXISTS");
    expect(await setup({ claimed: null }).service.claimForSend(T, ID)).toBeNull();
  });

  it('says on the card how the send ended', async () => {
    const sent = setup({ delivered: row({ status: 'sent', approved_by: 'Оля' }) });
    await sent.service.delivered(T, ID, 'sent');
    expect(sent.find('UPDATE reply_drafts d SET status = $3')[0].params).toEqual([ID, T, 'sent', null]);
    expect(sent.cardLine()).toMatch(/^✅ Надіслано о \d\d:\d\d · схвалено: Оля$/);
    const failed = setup();
    await failed.service.delivered(T, ID, 'failed');
    expect(failed.cardLine()).toBe('⚠️ Не вдалося надіслати. Напишіть клієнту в Direct.');
    const paused = setup();
    await paused.service.delivered(T, ID, 'paused');
    expect(paused.find('UPDATE reply_drafts d SET status = $3')[0].params).toEqual([ID, T, 'cancelled', 'paused']);
    expect(paused.cardLine()).toBe('⏸ AI-агент на паузі: не надіслано.');
    const manager = setup();
    await manager.service.delivered(T, ID, 'manager');
    expect(manager.cardLine()).toBe('👤 Менеджер відповів у Direct: чернетку скасовано.');
    // The pause caught it mid-send: the card doesn't claim nothing went.
    const partly = setup();
    await partly.service.delivered(T, ID, 'partly');
    expect(partly.find('UPDATE reply_drafts d SET status = $3')[0].params).toEqual([ID, T, 'sent', 'partly']);
    expect(partly.cardLine()).toBe('⏸ AI-агент на паузі: клієнт отримав лише частину цієї відповіді. Решту не надіслано.');
    // A draft that isn't being sent (closed meanwhile) is left as it is.
    const closed = setup({ delivered: null });
    await closed.service.delivered(T, ID, 'sent');
    expect(closed.telegram.editMessages).not.toHaveBeenCalled();
  });

  it('says on the card what a rework did when it ended without a reply', async () => {
    const t = setup();
    await t.service.reworkEnded(T, ID, 'question');
    expect(t.find("UPDATE reply_drafts d SET status = 'replaced', close_reason = 'no_reply'")[0].params).toEqual([ID, T]);
    expect(t.cardLine()).toContain('запитав команду');
  });
});

describe('ReplyDraftsService: the 10-minute check', () => {
  it('does nothing from the CLI scripts', async () => {
    const t = setup({ workerEnabled: false });
    await t.service.tick();
    expect(t.queries).toHaveLength(0);
  });

  it('reminds the team once after an hour and once four hours before the window closes, under the card', async () => {
    const t = setup({ reminders: [row()], lateReminders: [row({ id: OLD })] });
    await t.service.tick();
    const early = t.find('UPDATE reply_drafts d SET reminded_at')[0];
    expect(early.sql).toContain("d.mode = 'live' AND d.status = 'pending' AND d.reminded_at IS NULL");
    expect(early.sql).toContain('make_interval(mins => 60)');
    expect(t.find('UPDATE reply_drafts d SET late_reminded_at')[0].sql).toContain('make_interval(hours => 20)');
    expect(t.telegram.replyIn).toHaveBeenNthCalledWith(1, [{ chatId: '111', messageId: 700 }], reminderText.early);
    expect(t.telegram.replyIn).toHaveBeenNthCalledWith(2, [{ chatId: '111', messageId: 700 }], '⏰ Лишилося 4 год, щоб відповісти клієнту: потім Instagram не дасть AI-агенту написати.');
    // A reply to a reminder is feedback on the draft too.
    expect(t.find('UPDATE reply_drafts SET reminder_messages = reminder_messages ||')[0].params).toEqual([ID, JSON.stringify([{ chatId: '111', messageId: 801 }])]);
  });

  it("words the team's reminders for a reminder held for approval: nobody is waiting for it", async () => {
    const quiet = new Date('2026-12-10T08:00:00Z');
    const t = setup({ reminders: [row({ quiet_since: quiet })], lateReminders: [row({ id: OLD, quiet_since: quiet })] });
    await t.service.tick();
    expect(t.telegram.replyIn).toHaveBeenNthCalledWith(1, [{ chatId: '111', messageId: 700 }], reminderText.earlyFollowUp);
    expect(t.telegram.replyIn).toHaveBeenNthCalledWith(2, [{ chatId: '111', messageId: 700 }], reminderText.lateFollowUp(4));
  });

  it("expires a draft past Instagram's 24 hours, closes one lost mid-send, and posts a card no chat got", async () => {
    const t = setup({ expired: [row()], stuck: [row({ id: OLD })], undelivered: [row({ telegram_messages: [] })] });
    await t.service.tick();
    expect(t.find("UPDATE reply_drafts d SET status = 'expired'")[0].sql).toContain('make_interval(hours => 24)');
    expect(t.find("UPDATE reply_drafts d SET status = 'failed'")[0].sql).toContain("d.status = 'sending'");
    const lines = t.telegram.editMessages.mock.calls.map((_, i) => t.cardLine(i));
    expect(lines).toEqual(['⌛ Не надіслано: минуло 24 години, Instagram уже не дасть написати клієнту.', '⚠️ Не вдалося надіслати. Напишіть клієнту в Direct.']);
    expect(t.telegram.postToTenant).toHaveBeenCalledWith(T, expect.stringContaining('📝 Чернетка відповіді'), expect.any(Array));
  });

  it('sets the timer again for a draft whose rework or send lost it (a restart mid-turn)', async () => {
    const t = setup({ rearmed: 2 });
    await t.service.tick();
    const rearm = t.find('UPDATE conversations c SET reply_due_at = now() WHERE c.reply_due_at IS NULL')[0];
    expect(rearm.sql).toContain('(c.processing_until IS NULL OR c.processing_until < now())');
    expect(rearm.sql).toContain("d.updated_at < now() - interval '2 minutes'");
    expect(rearm.sql).toContain("d.status = 'rework' OR (d.status = 'approved' AND (d.send_not_before IS NULL OR d.send_not_before <= now()))");
  });

  it('cancels what a store holds once it is no longer in hybrid mode', async () => {
    const t = setup({ outside: [{ tenant_id: T, operating_mode: 'paused' }, { tenant_id: 't2', operating_mode: 'active' }] });
    await t.service.tick();
    const closes = t.find('UPDATE reply_drafts d SET status = $').map((q) => q.params);
    expect(closes).toEqual([
      [T, 'cancelled', 'paused'],
      ['t2', 'cancelled', 'mode'],
    ]);
  });
});
