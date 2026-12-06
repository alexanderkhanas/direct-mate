import { GraphHistoryClient, type GraphMessage } from '../onboarding/history/graph-history.client';
import { FirstContactReader, olderThanHeld, type FirstContactTurn } from './first-contact-reader';
import type { SummariseOutcome } from './contact-backgrounds.service';

const AGENCY = 'agency-ig';
const USER = 'igsid-1';
const msg = (id: string, from: string, at: string, message?: string): GraphMessage => ({
  id,
  from: { id: from },
  created_time: at,
  ...(message !== undefined ? { message } : {}),
});

/** Their thread as Meta returns it (newest first): June's inquiry, then today's message, which we hold. */
const THREAD = [
  msg('m4', USER, '2026-12-06T10:00:00Z', 'Добрий день, ми готові'),
  msg('m2', AGENCY, '2026-06-02T09:00:00Z', 'Від 18 000 грн на місяць'),
  msg('m1', USER, '2026-06-01T18:00:00Z', 'Скільки коштує тікток?'),
];

function respond(body: unknown, status = 200, usage?: number): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (usage !== undefined) headers.set('x-app-usage', JSON.stringify({ call_volume: usage }));
  return new Response(JSON.stringify(body), { status, headers });
}

interface Options {
  contact?: Record<string, unknown> | null;
  paused?: boolean;
  held?: Array<{ mid: string | null; created_at: string }>;
  /** What the user_id filter answers: a conversation, none, a 400 (filter refused), a 500, or Meta's code 4. */
  filter?: 'found' | 'none' | 400 | 500 | 'limit';
  thread?: GraphMessage[];
  summarise?: () => Promise<SummariseOutcome>;
}

function setup(opts: Options = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: s, params });
      if (s.includes('AS checked_today')) {
        return opts.contact === null
          ? []
          : [{ channel: 'instagram', external_user_id: USER, username: 'kava_ranok', full_name: 'Олена Коваль', background_checked_at: null, has_row: false, may_read: true, checked_today: 0, ...opts.contact }];
      }
      if (s.startsWith("SELECT value->>'pausedUntil'")) return opts.paused ? [{ paused_until: 'in an hour' }] : [];
      if (s.includes('access_token_encrypted')) {
        return [{ external_account_id: AGENCY, access_token_encrypted: 'enc', login_method: 'instagram', created_at: new Date('2026-12-02') }];
      }
      if (s.startsWith('SELECT m.external_message_id AS mid')) {
        return opts.held ?? [{ mid: 'm4', created_at: '2026-12-06T10:00:02Z' }];
      }
      return [[], 1];
    }),
  };
  const calls: string[] = [];
  global.fetch = jest.fn(async (url: string) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname.endsWith('/conversations')) {
      if (u.searchParams.get('user_id')) {
        const filter = opts.filter ?? 'found';
        if (filter === 400) return respond({ error: { message: 'Unsupported parameter', code: 100 } }, 400);
        if (filter === 500) return respond({ error: { message: 'Service unavailable', code: 2 } }, 500);
        if (filter === 'limit') return respond({ error: { message: '(#4) Application request limit reached', code: 4 } }, 403, 104);
        if (filter === 'none') return respond({ data: [] }, 200, 3);
      }
      return respond({ data: [{ id: 'conv-1', updated_time: '2026-12-06T10:00:00Z', participants: { data: [{ id: AGENCY }, { id: USER, username: 'kava_ranok' }] } }] }, 200, 3);
    }
    return respond({ id: 'conv-1', messages: { data: opts.thread ?? THREAD } }, 200, 6);
  }) as unknown as typeof fetch;
  const graph = new GraphHistoryClient(dataSource as never, { decrypt: () => 'token' } as never);
  const backgrounds = { summarise: jest.fn(opts.summarise ?? (async (): Promise<SummariseOutcome> => ({ status: 'saved', id: 'bg-1', kind: 'client' }))) };
  const reader = new FirstContactReader(dataSource as never, graph, backgrounds as never);
  const checked = () => queries.filter((q) => q.sql.startsWith('UPDATE customers SET background_checked_at = now()'));
  return { reader, queries, calls, backgrounds, checked };
}

const turn = (over: Partial<FirstContactTurn> = {}): FirstContactTurn => ({
  tenantId: 't1',
  customerId: 'cust-1',
  mode: 'live',
  source: 'instagram',
  timezone: 'Europe/Kyiv',
  agency: { name: 'Пробний кадр', services: ['TikTok'] },
  ...over,
});

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

describe('FirstContactReader.ensure', () => {
  it('reads the conversation with that contact, keeps what came before what we hold, and marks them checked', async () => {
    const { reader, calls, backgrounds, checked, queries } = setup();
    await expect(reader.ensure(turn())).resolves.toEqual({ status: 'read', kind: 'client' });

    expect(new URL(calls[0]).searchParams.get('user_id')).toBe(USER);
    const [[input]] = backgrounds.summarise.mock.calls as unknown as Array<[Record<string, unknown>]>;
    expect((input.messages as GraphMessage[]).map((m) => m.id)).toEqual(['m2', 'm1']);
    expect(input).toMatchObject({
      tenantId: 't1',
      channel: 'instagram',
      externalUserId: USER,
      username: 'kava_ranok',
      accountId: AGENCY,
      source: 'first_contact',
      threadUpdatedAt: '2026-12-06T10:00:00Z',
      agency: { name: 'Пробний кадр', services: ['TikTok'] },
    });
    expect(input.names).toEqual(expect.arrayContaining(['kava_ranok', 'Олена Коваль']));
    expect(checked()).toHaveLength(1);
    // Meta's usage reading is recorded, so the app's budget pause covers these reads too.
    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO app_state')).length).toBeGreaterThan(0);
  });

  it('a new contact (no conversation, or nothing before what we hold) is checked without a model call', async () => {
    const none = setup({ filter: 'none' });
    await expect(none.reader.ensure(turn())).resolves.toEqual({ status: 'none' });
    expect(none.backgrounds.summarise).not.toHaveBeenCalled();
    expect(none.checked()).toHaveLength(1);

    const fresh = setup({ thread: [THREAD[0]] });
    await expect(fresh.reader.ensure(turn())).resolves.toEqual({ status: 'none' });
    expect(fresh.backgrounds.summarise).not.toHaveBeenCalled();
    expect(fresh.checked()).toHaveLength(1);
  });

  it.each([
    ['a demo turn (the test chat, the simulator)', { mode: 'demo' as const }, 'mode'],
    ['a turn from another source', { source: 'owner_test' }, 'source'],
  ])('reads nothing for %s', async (_what, over, reason) => {
    const { reader, calls, queries } = setup();
    await expect(reader.ensure(turn(over))).resolves.toEqual({ status: 'skipped', reason });
    expect(calls).toHaveLength(0);
    expect(queries).toHaveLength(0);
  });

  it.each([
    ['a contact who is not on Instagram (the test chat)', { channel: 'test' }, 'channel'],
    ['a contact already checked', { background_checked_at: new Date() }, 'checked'],
    ['a contact the batch already read', { has_row: true }, 'has_background'],
    ['a store without the read permission', { may_read: false }, 'no_permission'],
    ['a store past its daily reads', { checked_today: 100 }, 'daily_cap'],
  ])('reads nothing for %s', async (_what, contact, reason) => {
    const { reader, calls, checked } = setup({ contact });
    await expect(reader.ensure(turn())).resolves.toEqual({ status: 'skipped', reason });
    expect(calls).toHaveLength(0);
    expect(checked()).toHaveLength(0);
  });

  it("reads nothing while Meta's budget is paused, and leaves the contact unchecked", async () => {
    const { reader, calls, checked } = setup({ paused: true });
    await expect(reader.ensure(turn())).resolves.toEqual({ status: 'skipped', reason: 'budget' });
    expect(calls).toHaveLength(0);
    expect(checked()).toHaveLength(0);
  });

  it('a Graph failure keeps nothing, leaves the contact unchecked, and waits before trying them again', async () => {
    const { reader, checked, calls } = setup({ filter: 500 });
    await expect(reader.ensure(turn())).resolves.toMatchObject({ status: 'failed' });
    expect(checked()).toHaveLength(0);
    await expect(reader.ensure(turn())).resolves.toEqual({ status: 'skipped', reason: 'failed_recently' });
    expect(calls).toHaveLength(1);
  });

  it("Meta's code 4 pauses every store's reads for an hour", async () => {
    const { reader, queries } = setup({ filter: 'limit' });
    await expect(reader.ensure(turn())).resolves.toMatchObject({ status: 'failed' });
    const pause = queries.find((q) => q.sql.startsWith('INSERT INTO app_state') && q.params.length === 1);
    expect(pause?.sql).toContain("'pausedUntil', now() + interval '1 hour'");
  });

  it("a failed summary leaves the contact unchecked, so their next message tries again", async () => {
    const { reader, checked } = setup({ summarise: async () => ({ status: 'failed', error: 'timeout' }) });
    await expect(reader.ensure(turn())).resolves.toEqual({ status: 'failed', error: 'timeout' });
    expect(checked()).toHaveLength(0);
  });

  it('when Meta refuses the user_id filter, finds the conversation at the top of the list', async () => {
    const { reader, calls, backgrounds } = setup({ filter: 400 });
    await expect(reader.ensure(turn())).resolves.toEqual({ status: 'read', kind: 'client' });
    expect(calls.filter((c) => c.includes('/conversations'))).toHaveLength(2);
    expect(backgrounds.summarise).toHaveBeenCalledTimes(1);
  });

  it('messages that arrive together share one read', async () => {
    let release: () => void = () => undefined;
    const { reader, backgrounds } = setup({
      summarise: () =>
        new Promise<SummariseOutcome>((resolve) => {
          release = () => resolve({ status: 'saved', id: 'bg-1', kind: 'client' });
        }),
    });
    const first = reader.ensure(turn());
    const second = reader.ensure(turn());
    await new Promise((r) => setTimeout(r, 20));
    release();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { status: 'read', kind: 'client' },
      { status: 'read', kind: 'client' },
    ]);
    expect(backgrounds.summarise).toHaveBeenCalledTimes(1);
  });

  it('stops waiting at its limit while the read carries on and keeps what it found', async () => {
    let release: () => void = () => undefined;
    const { reader, checked } = setup({
      summarise: () =>
        new Promise<SummariseOutcome>((resolve) => {
          release = () => resolve({ status: 'saved', id: 'bg-1', kind: 'client' });
        }),
    });
    reader.waitMs = 10;
    await expect(reader.ensure(turn())).resolves.toEqual({ status: 'pending' });
    expect(checked()).toHaveLength(0);
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(checked()).toHaveLength(1);
  });
});

describe('olderThanHeld', () => {
  it('cuts at the oldest message we hold that Meta also returns', () => {
    const held = { mids: new Set(['m4']), earliest: new Date('2026-12-06T10:00:02Z') };
    expect(olderThanHeld(THREAD, held).map((m) => m.id)).toEqual(['m2', 'm1']);
  });

  it("cuts by time, a minute before the oldest message we hold, when none of our ids are among Meta's", () => {
    const held = { mids: new Set<string>(), earliest: new Date('2026-12-06T10:00:30Z') };
    expect(olderThanHeld(THREAD, held).map((m) => m.id)).toEqual(['m2', 'm1']);
    expect(olderThanHeld(THREAD, { mids: new Set<string>(), earliest: new Date('2026-06-02T09:00:30Z') }).map((m) => m.id)).toEqual(['m1']);
  });

  it('keeps the whole thread when we hold nothing of the contact', () => {
    expect(olderThanHeld(THREAD, { mids: new Set<string>(), earliest: null })).toHaveLength(3);
  });
});
