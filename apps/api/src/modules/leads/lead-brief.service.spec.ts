import { applyPatch, LeadBriefService, type LeadBriefView } from './lead-brief.service';

const SCOPE = { tenantId: 't1', conversationId: 'c1', customerId: 'u1' };

const ROW = {
  id: 'b1',
  conversation_id: 'c1',
  kind: 'client',
  status: 'collecting',
  services: ['tiktok'],
  answers: { niche: 'йога' },
  referral: false,
  contact_telegram: null,
  contact_phone: null,
  contact_name: null,
  contact_instagram_ok: false,
  preferred_call_time: null,
  summary: null,
  details_sent: [],
  submitted_at: null,
};

const VIEW: LeadBriefView = {
  id: 'b1',
  conversationId: 'c1',
  kind: 'client',
  status: 'collecting',
  services: ['tiktok'],
  answers: { niche: 'йога' },
  referral: false,
  contact: { telegram: null, phone: null, name: null, instagramOk: false },
  preferredCallTime: null,
  summary: null,
  detailsSent: [],
  submittedAt: null,
  skipped: [],
};

/** A data source that answers by SQL and records every statement. */
function setup(answer: (sql: string, params: unknown[]) => unknown) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    return answer(sql, params);
  });
  const dataSource = { query, transaction: jest.fn(async (fn: (m: { query: typeof query }) => unknown) => fn({ query })) };
  return { service: new LeadBriefService(dataSource as never), statements };
}

describe('applyPatch', () => {
  it('adds services once, merges answers, and replaces the rest only where given', () => {
    const next = applyPatch(VIEW, {
      kind: 'client',
      services: ['tiktok', 'shoot_day'],
      answers: { budget: ' до 20 тисяч ', goal: '   ' },
      contact: { telegram: '@yoga_demo' },
    });
    expect(next.services).toEqual(['tiktok', 'shoot_day']);
    expect(next.answers).toEqual({ niche: 'йога', budget: 'до 20 тисяч' });
    expect(next.contact).toEqual({ telegram: '@yoga_demo', phone: null, name: null, instagramOk: false });
    expect(applyPatch(next, { summary: 'Студія йоги' }).contact.telegram).toBe('@yoga_demo');
  });
});

describe('LeadBriefService', () => {
  it("reads the conversation's brief: collecting first, else the last one it submitted", async () => {
    const { service, statements } = setup(() => [ROW]);
    expect(await service.current(SCOPE)).toEqual(VIEW);
    expect(statements[0].sql).toContain("status IN ('collecting', 'submitted')");
    expect(statements[0].sql).toContain("ORDER BY (status = 'collecting') DESC");
    expect(statements[0].params).toEqual(['t1', 'c1']);
  });

  it("creates a brief on the first write, carrying the contact from the customer's latest one", async () => {
    let created = false;
    const { service, statements } = setup((sql) => {
      if (sql.includes('FOR UPDATE')) return created ? [{ id: 'b1' }] : [];
      if (sql.includes('SELECT contact_telegram')) return [{ contact_telegram: '@yoga_demo', contact_phone: null, contact_name: 'Ірина', contact_instagram_ok: false }];
      if (sql.includes('INSERT INTO lead_briefs')) {
        created = true;
        return [{ id: 'b1' }];
      }
      if (sql.includes('FROM lead_briefs WHERE id = $1')) return [ROW];
      return [];
    });
    await service.update(SCOPE, { answers: { budget: '20 тисяч' } });
    const insert = statements.find((s) => s.sql.startsWith('INSERT INTO lead_briefs'))!;
    expect(insert.sql).toContain("ON CONFLICT (conversation_id) WHERE status = 'collecting' DO NOTHING");
    expect(insert.params).toEqual(['t1', 'c1', 'u1', '@yoga_demo', null, 'Ірина', false]);
    const update = statements.find((s) => s.sql.startsWith('UPDATE lead_briefs SET kind'))!;
    expect(update.params[0]).toBe('b1');
    expect(JSON.parse(update.params[3] as string)).toEqual({ niche: 'йога', budget: '20 тисяч' });
  });

  it('submits a collecting brief once, its card owed to the team from the same statement when it is live', async () => {
    const first = setup(() => [[{ id: 'b1' }], 1]);
    expect(await first.service.submit('t1', 'b1', { live: true })).toBe(true);
    expect(first.statements[0].sql).toContain("WHERE id = $1 AND tenant_id = $2 AND status = 'collecting'");
    expect(first.statements[0].sql).toContain('card_due_at = CASE WHEN $3 THEN now() END');
    expect(first.statements[0].params).toEqual(['b1', 't1', true]);
    const again = setup(() => [[], 0]);
    expect(await again.service.submit('t1', 'b1', { live: false })).toBe(false);
  });

  /** `update` on a submitted brief; `owed`: what the check for a brief with a real team returns. */
  const adding = async (status: string, owed: Array<{ card_changes: unknown }>) => {
    let written = false;
    const t = setup((sql) => {
      if (sql.includes('FOR UPDATE')) return [{ id: 'b1' }];
      if (sql.includes('SET kind')) written = true;
      if (sql.includes('SELECT card_changes')) return owed;
      if (sql.includes('FROM lead_briefs WHERE id = $1')) return [{ ...ROW, status, answers: written ? { niche: 'йога', budget: '20 тисяч' } : ROW.answers }];
      return [];
    });
    await t.service.update(SCOPE, { answers: { budget: '20 тисяч' } });
    return t.statements.find((s) => s.sql.includes('SET card_changes'));
  };

  it("owes the team what an update adds to a brief they have, merged with what they don't have yet", async () => {
    const owed = (await adding('submitted', [{ card_changes: { answers: { goal: 'продажі' } } }]))!;
    expect(JSON.parse(owed.params[1] as string)).toEqual({ answers: { goal: 'продажі', budget: '20 тисяч' } });
    expect(owed.sql).toContain('card_due_at = now()');
  });

  it('owes nothing for a brief still collecting, or one no real team has (the simulator, a demo)', async () => {
    expect(await adding('collecting', [{ card_changes: null }])).toBeUndefined();
    expect(await adding('submitted', [])).toBeUndefined();
  });

  it('claims the follow-up ping once', async () => {
    const before = new Date('2026-12-03T10:00:00Z');
    const follow = setup(() => [[{ ...ROW, status: 'submitted' }], 1]);
    expect((await follow.service.claimFollowUp(SCOPE, before))?.status).toBe('submitted');
    expect(follow.statements[0].sql).toContain('followup_conversation_id IS DISTINCT FROM $3');
    // Only from a new conversation: where the brief came from, the team hears additions instead.
    expect(follow.statements[0].sql).toContain('AND conversation_id IS DISTINCT FROM $3');
    expect(follow.statements[0].sql).toContain('submitted_at < $4');
    expect(follow.statements[0].params).toEqual(['t1', 'u1', 'c1', before]);
    expect(await setup(() => [[], 0]).service.claimFollowUp(SCOPE, before)).toBeNull();
  });

  it('records a «що входить» text as sent at most once', async () => {
    const { service, statements } = setup((sql) => (sql.includes('FOR UPDATE') ? [{ id: 'b1' }] : []));
    await service.recordDetailsSent(SCOPE, 'tiktok');
    const append = statements.find((s) => s.sql.includes('array_append'))!;
    expect(append.sql).toContain('NOT ($2 = ANY(details_sent))');
    expect(append.params).toEqual(['b1', 'tiktok']);
  });
});
