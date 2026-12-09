import type { GraphMessage } from '../onboarding/history/graph-history.client';
import { ContactBackgroundsService, type SummariseInput } from './contact-backgrounds.service';
import type { ReaderResult } from './thread-reader';

const AGENCY = 'agency-ig';
const msg = (id: string, from: string, at: string, message?: string): GraphMessage => ({
  id,
  from: { id: from },
  created_time: at,
  ...(message !== undefined ? { message } : {}),
});

const THREAD = [
  msg('m1', 'u1', '2026-11-01T10:00:00Z', 'Скільки коштує тікток? Я olena_k, 067 123 45 67'),
  msg('m2', AGENCY, '2026-11-01T11:00:00Z', 'Від 18 000 грн на місяць. Зідзвонимось?'),
];

const READING: ReaderResult = {
  reading: {
    kind: 'client',
    stage: 'call_planned',
    waitingOn: 'contact',
    summary: 'Хочуть TikTok для кавʼярні (olena_k). Агенція назвала від 18 000 грн і запропонувала дзвінок.',
    agreed: ['Від 18 000 грн на місяць'],
    open: [],
  },
  model: 'gpt-test',
  ms: 10,
};

function setup(
  opts: { reading?: ReaderResult; hidden?: boolean; rows?: unknown[]; counts?: unknown[]; forgotten?: boolean; neverAnswer?: unknown } = {},
) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: s, params });
      if (s.startsWith('INSERT INTO contact_backgrounds')) return opts.hidden ? [[], 0] : [[{ id: 'bg-1' }], 1];
      if (s.includes('GROUP BY 1, 2, 3, 4')) return opts.counts ?? [];
      if (s.includes('cu.id AS customer_id')) return opts.rows ?? [];
      if (s.includes("flow_config->'agency'->'engagement'->'neverAnswer'")) return [{ names: opts.neverAnswer ?? null }];
      if (s.startsWith('UPDATE contact_backgrounds SET hidden_at')) return opts.forgotten === false ? [[], 0] : [[{ id: 'bg-1' }], 1];
      return [];
    }),
  };
  const reader = { read: jest.fn(async () => opts.reading ?? READING) };
  const service = new ContactBackgroundsService(dataSource as never, reader as never);
  return { service, queries, reader };
}

const input = (over: Partial<SummariseInput> = {}): SummariseInput => ({
  tenantId: 't1',
  channel: 'instagram',
  externalUserId: 'u1',
  username: 'olena_k',
  accountId: AGENCY,
  names: ['olena_k'],
  messages: THREAD,
  threadUpdatedAt: '2026-11-01T11:00:00Z',
  source: 'batch',
  timezone: 'Europe/Kyiv',
  agency: { name: 'Пробний кадр', services: ['TikTok', 'Instagram'] },
  ...over,
});

describe('ContactBackgroundsService.summarise', () => {
  it('reads the thread redacted and keeps only the cleaned conclusions', async () => {
    const { service, reader, queries } = setup();
    await expect(service.summarise(input())).resolves.toEqual({ status: 'saved', id: 'bg-1', kind: 'client' });

    const [[read]] = reader.read.mock.calls as unknown as Array<[{ thread: string; agencyName: string; services: string[] }]>;
    expect(read.agencyName).toBe('Пробний кадр');
    expect(read.services).toEqual(['TikTok', 'Instagram']);
    expect(read.thread).toContain("Контакт: Скільки коштує тікток? Я [ім'я], [телефон]");
    expect(read.thread).not.toContain('olena_k');

    const insert = queries.find((q) => q.sql.startsWith('INSERT INTO contact_backgrounds'))!;
    expect(insert.sql).toContain('WHERE contact_backgrounds.hidden_at IS NULL');
    const [tenant, channel, external, username, kind, stage, waiting, lastFrom, summary, agreed, open, lastAt, updated, count, source, model, notes] =
      insert.params;
    expect([tenant, channel, external, username, kind, stage, waiting, lastFrom]).toEqual([
      't1', 'instagram', 'u1', 'olena_k', 'client', 'call_planned', 'contact', 'agency',
    ]);
    expect(summary).toBe("Хочуть TikTok для кавʼярні ([ім'я]). Агенція назвала від 18 000 грн і запропонувала дзвінок.");
    expect(JSON.parse(agreed as string)).toEqual(['Від 18 000 грн на місяць']);
    expect(JSON.parse(open as string)).toEqual([]);
    expect((lastAt as Date).toISOString()).toBe('2026-11-01T11:00:00.000Z');
    expect([updated, count, source, model, notes]).toEqual(['2026-11-01T11:00:00Z', 2, 'batch', 'gpt-test', null]);
    // No message text is ever written.
    expect(JSON.stringify(insert.params)).not.toContain('Зідзвонимось');
  });

  it('keeps a contact who never wrote a word as no_words, without a model call', async () => {
    const { service, reader, queries } = setup();
    const out = await service.summarise(input({ messages: [msg('m1', 'u1', '2026-11-01T10:00:00Z', '🔥'), msg('m2', AGENCY, '2026-11-01T10:05:00Z', 'Дякуємо!')] }));
    expect(out).toEqual({ status: 'no_words', id: 'bg-1' });
    expect(reader.read).not.toHaveBeenCalled();
    expect(queries.find((q) => q.sql.startsWith('INSERT'))?.params[4]).toBe('no_words');
  });

  it('keeps nothing for an empty thread or a failed read, and leaves a forgotten contact alone', async () => {
    const empty = setup();
    await expect(empty.service.summarise(input({ messages: [] }))).resolves.toEqual({ status: 'empty' });
    expect(empty.queries).toHaveLength(0);

    const failed = setup({ reading: { reading: null, model: 'gpt-test', ms: 5, error: 'timeout' } });
    await expect(failed.service.summarise(input())).resolves.toEqual({ status: 'failed', error: 'timeout' });
    expect(failed.queries.some((q) => q.sql.startsWith('INSERT'))).toBe(false);

    const hidden = setup({ hidden: true });
    await expect(hidden.service.summarise(input())).resolves.toEqual({ status: 'hidden' });
  });

  it("asks for the agency's notes in the batch and keeps them, cleaned (step 2)", async () => {
    const withNotes: ReaderResult = {
      ...READING,
      reading: {
        ...READING.reading!,
        agencyNotes: {
          services: [{ name: 'Ведення TikTok', prices: ['від 18 000 грн на місяць'], about: 'Ведемо TikTok під ключ: сценарії, зйомка, монтаж' }],
          includes: [],
          questions: ['Чим займається ваш бізнес?'],
          declined: [],
          call: 'Зідзвонимось на 15 хвилин',
          jobSeekerReply: '',
          vendorReply: '',
          terms: ['Працюємо за договором'],
          example: { contact: '', agency: '' },
        },
      },
    };
    const { service, reader, queries } = setup({ reading: withNotes });
    await service.summarise(input({ notes: true }));
    expect(reader.read).toHaveBeenCalledWith(expect.anything(), { timeoutMs: 60_000, notes: true });
    const notes = JSON.parse(queries.find((q) => q.sql.startsWith('INSERT'))!.params[16] as string);
    expect(notes).toEqual({
      services: [{ name: 'Ведення TikTok', prices: ['від 18 000 грн на місяць'], about: 'Ведемо TikTok під ключ: сценарії, зйомка, монтаж' }],
      includes: [],
      questions: ['Чим займається ваш бізнес?'],
      declined: [],
      call: 'Зідзвонимось на 15 хвилин',
      jobSeekerReply: null,
      vendorReply: null,
      terms: ['Працюємо за договором'],
      example: null,
    });
  });

  it('keeps the label alone for a team chat', async () => {
    const { service, queries } = setup({ reading: { ...READING, reading: { ...READING.reading!, kind: 'team' } } });
    await expect(service.summarise(input())).resolves.toEqual({ status: 'saved', id: 'bg-1', kind: 'team' });
    const params = queries.find((q) => q.sql.startsWith('INSERT'))!.params;
    expect([params[4], params[5], params[6], params[8], params[9], params[10]]).toEqual(['team', null, null, null, '[]', '[]']);
  });
});

describe('ContactBackgroundsService reads', () => {
  it("the agent's background: matched by the contact's Instagram id, not forgotten, not no_words", async () => {
    const { service, queries } = setup();
    await expect(service.forContact('t1', 'cust-1')).resolves.toBeNull();
    const sql = queries[0].sql;
    expect(sql).toContain('cu.channel = b.channel AND cu.external_user_id = b.external_user_id');
    expect(sql).toContain('b.hidden_at IS NULL');
    expect(sql).toContain("b.kind <> 'no_words'");
    expect(queries[0].params).toEqual(['cust-1', 't1']);
  });

  it("the owner's list: rows with the contact we hold, and counts by kind, awaiting, matched and forgotten", async () => {
    const { service } = setup({
      rows: [
        {
          id: 'bg-1', external_user_id: 'u1', username: 'olena_k', kind: 'client', stage: 'new', waiting_on: 'agency', last_from: 'contact',
          summary: 'Питали ціну', agreed: [], open_items: ['Ціна'], last_message_at: '2026-11-01T10:00:00Z', read_at: '2026-12-06T10:00:00Z',
          source: 'batch', messages_read: 3, customer_id: 'cust-1', conversation_id: 'conv-1',
        },
      ],
      counts: [
        { kind: 'client', waiting_on: 'agency', matched: true, hidden: false, n: 3 },
        { kind: 'client', waiting_on: 'contact', matched: false, hidden: false, n: 2 },
        { kind: 'team', waiting_on: null, matched: false, hidden: false, n: 4 },
        { kind: 'client', waiting_on: 'agency', matched: false, hidden: true, n: 1 },
      ],
    });
    const list = await service.list('t1');
    expect(list.counts).toEqual({ total: 9, byKind: { client: 5, team: 4 }, awaiting: 3, matched: 3, forgotten: 1 });
    expect(list.rows[0]).toMatchObject({
      id: 'bg-1', kind: 'client', open: ['Ціна'], customerId: 'cust-1', conversationId: 'conv-1', neverAnswer: false,
    });
    expect(list.rows[0].lastMessageAt?.toISOString()).toBe('2026-11-01T10:00:00.000Z');
  });

  it("marks the rows whose username is on the never-answer list, however it was written there", async () => {
    const row = (id: string, username: string | null) => ({
      id, external_user_id: id, username, kind: 'team', stage: null, waiting_on: null, last_from: 'contact', summary: null,
      agreed: [], open_items: [], last_message_at: null, read_at: '2026-12-06T10:00:00Z', source: 'batch', messages_read: 2,
      customer_id: null, conversation_id: null,
    });
    const { service } = setup({
      rows: [row('a', 'olya.team'), row('b', 'Actor.Max'), row('c', 'stranger'), row('d', null)],
      neverAnswer: ['@olya.team', 'https://www.instagram.com/actor.max/', 42],
    });
    const list = await service.list('t1');
    expect(list.rows.map((r) => [r.id, r.neverAnswer])).toEqual([['a', true], ['b', true], ['c', false], ['d', false]]);
  });

  it('«Забути» clears the text and the username, and only in the store', async () => {
    const { service, queries } = setup();
    await expect(service.forget('t1', 'bg-1')).resolves.toBe(true);
    const sql = queries[0].sql;
    for (const field of ['hidden_at = now()', 'username = NULL', 'summary = NULL', "agreed = '[]'::jsonb", "open_items = '[]'::jsonb"]) {
      expect(sql).toContain(field);
    }
    expect(sql).toContain('WHERE id = $1 AND tenant_id = $2 AND hidden_at IS NULL');
    expect(queries[0].params).toEqual(['bg-1', 't1']);
    await expect(setup({ forgotten: false }).service.forget('t1', 'bg-2')).resolves.toBe(false);
  });

  it('hands the draft every conversation\'s notes, not forgotten, newest first', async () => {
    const { service, queries } = setup();
    await expect(service.notesForDraft('t1')).resolves.toEqual([]);
    expect(queries[0].sql).toContain('hidden_at IS NULL AND agency_notes IS NOT NULL');
    expect(queries[0].sql).toContain('ORDER BY last_message_at DESC NULLS LAST');
    expect(queries[0].params).toEqual(['t1']);
  });

  it('withdrawing the read permission deletes every row of the store and lets contacts be checked again', async () => {
    const { service, queries } = setup();
    await service.clearAll('t1');
    expect(queries.map((q) => q.sql)).toEqual([
      'DELETE FROM contact_backgrounds WHERE tenant_id = $1',
      'UPDATE customers SET background_checked_at = NULL WHERE tenant_id = $1 AND background_checked_at IS NOT NULL',
    ]);
  });
});
