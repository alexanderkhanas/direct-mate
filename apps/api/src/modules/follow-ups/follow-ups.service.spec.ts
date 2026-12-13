import { clockIn, FollowUpsService, FOLLOW_UPS_PER_DAY, withinHours } from './follow-ups.service';

// The service against a fake database: what is under test is which stores it checks, when, and what each SQL asks.

interface Store {
  tenant_id: string;
  agent_profile: string | null;
  agency: unknown;
  timezone: string | null;
}

function setup(opts: { stores?: Store[]; sentToday?: number; marked?: string[]; pending?: unknown[]; workerEnabled?: boolean } = {}) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('FROM store_configs sc')) return opts.stores ?? [];
      if (sql.includes('count(*)::int AS count FROM follow_ups')) return [{ count: opts.sentToday ?? 0 }];
      if (sql.includes('WITH candidates AS')) return [(opts.marked ?? []).map((id) => ({ id })), (opts.marked ?? []).length];
      if (sql.includes('SELECT id, status, quiet_since FROM follow_ups')) return opts.pending ?? [];
      if (sql.includes('RETURNING')) return [[], 0];
      return [];
    }),
  };
  const config = { get: (key: string) => (key === 'followUps.workerEnabled' ? (opts.workerEnabled ?? true) : undefined) };
  const service = new FollowUpsService(dataSource as never, config as never);
  return { service, queries, dataSource };
}

const AGENCY_STORE: Store = {
  tenant_id: 't1',
  agent_profile: 'agency',
  agency: { engagement: { followUp: { afterHours: 4 } } },
  timezone: 'Europe/Kyiv',
};
/** 14:00 in Kyiv (UTC+2 in December). */
const AFTERNOON = new Date('2026-12-14T12:00:00Z');
/** 21:30 in Kyiv. */
const NIGHT = new Date('2026-12-14T19:30:00Z');

describe('FollowUpsService: which conversations are due a reminder (stage 7)', () => {
  it('marks the conversations of an agency store with reminders on, within its hours', async () => {
    const t = setup({ stores: [AGENCY_STORE], marked: ['c1', 'c2'] });
    expect(await t.service.markDueAll(AFTERNOON)).toBe(2);
    const mark = t.queries.find((q) => q.sql.includes('WITH candidates AS'))!;
    expect(mark.params).toEqual(['t1', 4, FOLLOW_UPS_PER_DAY]);
  });

  it('asks the database only for stores in active or hybrid mode, with the reply permission and the setting', async () => {
    const t = setup();
    await t.service.markDueAll(AFTERNOON);
    const stores = t.queries[0].sql;
    expect(stores).toContain(`sc.operating_mode IN ('active', 'hybrid')`);
    expect(stores).toContain('ts.direct_reply_allowed_at IS NOT NULL');
    expect(stores).toContain(`sc.flow_config->'agency'->'engagement'->'followUp' IS NOT NULL`);
  });

  it('skips a store outside its hours, the default 10:00–20:00 or its own, and one whose profile sends no reminders', async () => {
    const night = setup({ stores: [AGENCY_STORE] });
    expect(await night.service.markDueAll(NIGHT)).toBe(0);
    expect(night.queries.some((q) => q.sql.includes('WITH candidates AS'))).toBe(false);

    const late = { ...AGENCY_STORE, agency: { engagement: { followUp: { afterHours: 4, from: '12:00', to: '22:00' } } } };
    const own = setup({ stores: [late], marked: ['c1'] });
    expect(await own.service.markDueAll(NIGHT)).toBe(1);

    const shop = setup({ stores: [{ ...AGENCY_STORE, agent_profile: 'shop' }] });
    expect(await shop.service.markDueAll(AFTERNOON)).toBe(0);
    const broken = setup({ stores: [{ ...AGENCY_STORE, agency: { engagement: { followUp: { afterHours: 99 } } } }] });
    expect(await broken.service.markDueAll(AFTERNOON)).toBe(0);
    expect([...shop.queries, ...broken.queries].some((q) => q.sql.includes('WITH candidates AS'))).toBe(false);
  });

  it('marks no more than the daily cap allows', async () => {
    const full = setup({ stores: [AGENCY_STORE], sentToday: FOLLOW_UPS_PER_DAY });
    expect(await full.service.markDueAll(AFTERNOON)).toBe(0);
    expect(full.queries.some((q) => q.sql.includes('WITH candidates AS'))).toBe(false);
    const some = setup({ stores: [AGENCY_STORE], sentToday: FOLLOW_UPS_PER_DAY - 3 });
    await some.service.markDueAll(AFTERNOON);
    expect(some.queries.find((q) => q.sql.includes('WITH candidates AS'))!.params).toEqual(['t1', 4, 3]);
  });

  it("checks in one statement everything that keeps a conversation from a reminder, and sets the reply timer", async () => {
    const t = setup({ stores: [AGENCY_STORE] });
    await t.service.markDueAll(AFTERNOON);
    const sql = t.queries.find((q) => q.sql.includes('WITH candidates AS'))!.sql;
    for (const condition of [
      `c.channel = 'instagram' AND c.status = 'active'`,
      'c.reply_due_at IS NULL',
      `last.role = 'assistant' AND last.created_at < now() - make_interval(hours => $2::int)`,
      `m.delivery_status IS DISTINCT FROM 'failed'`,
      `u.role = 'user')\n                    > now() - make_interval(hours => 20)`,
      `cu.agent_standing IS DISTINCT FROM 'mute'`,
      'FROM follow_ups f WHERE f.conversation_id = c.id',
      `d.status IN ('pending', 'approved', 'rework', 'sending')`,
      `q.status = 'open' OR (q.status = 'answered' AND q.relayed_at IS NULL)`,
      `b.status = 'submitted' OR b.kind IN ('job_seeker', 'vendor')`,
      `->>'verdict' IN ('client_in_work', 'job_seeker', 'vendor')`,
      'ON CONFLICT (conversation_id) DO NOTHING',
      'SET reply_due_at = COALESCE(c.reply_due_at, now())',
    ]) {
      expect(sql).toContain(condition);
    }
  });

  it('closes a reminder whose turn never ran before it marks new ones, and does nothing when the worker is off', async () => {
    const t = setup({ stores: [AGENCY_STORE] });
    await t.service.tick();
    expect(t.queries[0].sql).toContain(`SET status = 'cancelled', reason = 'not_run'`);
    const off = setup({ stores: [AGENCY_STORE], workerEnabled: false });
    await off.service.tick();
    expect(off.queries).toEqual([]);
  });
});

describe('FollowUpsService: a reminder after it is marked', () => {
  it('finds the reminder a turn is for: a due one, or the drafted one for a rework', async () => {
    const quiet = new Date('2026-12-14T08:00:00Z');
    const t = setup({ pending: [{ id: 'f1', status: 'due', quiet_since: quiet }] });
    expect(await t.service.pending('t1', 'c1', false)).toEqual({ id: 'f1', status: 'due', quietSince: quiet });
    expect(t.queries[0].params).toEqual(['t1', 'c1', false]);
    expect(t.queries[0].sql).toContain(`status = 'due' OR (status = 'drafted' AND $3::boolean)`);
    expect(await setup().service.pending('t1', 'c1', true)).toBeNull();
  });

  it('settles only an open reminder, keeping a drafted one open', async () => {
    const t = setup();
    await t.service.settle('f1', { status: 'sent', traceId: 'tr1' });
    expect(t.queries[0].params).toEqual(['f1', 'sent', null, 'tr1', null]);
    expect(t.queries[0].sql).toContain(`WHERE id = $1 AND status IN ('due', 'drafted')`);
    expect(t.queries[0].sql).toContain(`done_at = CASE WHEN $2 = 'drafted' THEN NULL ELSE now() END`);
  });

  it('drops a due reminder when the contact writes, and marks a sent one answered, by contact', async () => {
    const t = setup();
    await t.service.contactWrote('t1', 'cust1');
    expect(t.queries[0].params).toEqual(['t1', 'cust1']);
    expect(t.queries[0].sql).toContain(`WHERE tenant_id = $1 AND customer_id = $2 AND (status = 'due' OR (status = 'sent' AND answered_at IS NULL))`);
    expect(t.queries[0].sql).toContain(`reason = CASE WHEN status = 'due' THEN 'contact_wrote' ELSE reason END`);
  });

  it('drops a due reminder when a manager writes in the Direct', async () => {
    const t = setup();
    await t.service.managerWrote('t1', 'c1');
    expect(t.queries[0].params).toEqual(['t1', 'c1']);
    expect(t.queries[0].sql).toContain(`SET status = 'cancelled', reason = 'manager'`);
    expect(t.queries[0].sql).toContain(`status = 'due'`);
  });
});

describe('reminder hours', () => {
  it("reads the clock in the store's timezone, Kyiv when it has none or a broken one", () => {
    expect(clockIn(AFTERNOON, 'Europe/Kyiv')).toBe('14:00');
    expect(clockIn(AFTERNOON, 'Europe/London')).toBe('12:00');
    expect(clockIn(AFTERNOON, null)).toBe('14:00');
    expect(clockIn(AFTERNOON, 'Mars/Olympus')).toBe('14:00');
    expect(clockIn(new Date('2026-12-14T22:05:00Z'), 'Europe/Kyiv')).toBe('00:05');
  });

  it('is within the hours from the start, up to but not at the end', () => {
    const hours = { from: '10:00', to: '20:00' };
    expect(withinHours('10:00', hours)).toBe(true);
    expect(withinHours('19:59', hours)).toBe(true);
    expect(withinHours('09:59', hours)).toBe(false);
    expect(withinHours('20:00', hours)).toBe(false);
  });
});
