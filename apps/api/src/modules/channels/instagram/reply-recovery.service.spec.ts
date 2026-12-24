import { Logger } from '@nestjs/common';
import { ReplyRecoveryService } from './reply-recovery.service';

function setup(rows: Array<{ id: string; tenant_id: string; again: boolean }>) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
      // As the Postgres driver answers an UPDATE … RETURNING.
      if (sql.includes('WITH lost')) return [rows, rows.length];
      if (sql.includes('FROM tenants')) return [{ id: 't1', name: 'TapTap' }];
      return [[], 0];
    }),
  };
  const telegram = { notifyPlatform: jest.fn(async (_text: string) => undefined) };
  const config = { get: () => 'https://platform.test/' };
  return { service: new ReplyRecoveryService(dataSource as never, telegram as never, config as never), queries, telegram };
}

beforeEach(() => {
  for (const level of ['warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('ReplyRecoveryService', () => {
  it('answers again without a word to anyone, leaving out what is being answered now', async () => {
    const t = setup([{ id: 'c1', tenant_id: 't1', again: true }]);
    await t.service.rearm(['busy-1']);
    expect(t.queries).toHaveLength(1);
    expect(t.queries[0].params[0]).toEqual(['busy-1']);
    expect(t.telegram.notifyPlatform).not.toHaveBeenCalled();
  });

  it('tells us once about those it gave up on: the store and a link to each, ten named', async () => {
    const t = setup(Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, tenant_id: 't1', again: false })));
    await t.service.rearm([]);
    expect(t.telegram.notifyPlatform).toHaveBeenCalledTimes(1);
    const text = t.telegram.notifyPlatform.mock.calls[0][0];
    expect(text).toContain('🏪 «TapTap»: https://platform.test/conversations/c0');
    expect(text.match(/🏪/g)).toHaveLength(10);
    expect(text).toContain('…і ще 2');
  });

  it('does nothing when nothing is owed', async () => {
    const t = setup([]);
    await t.service.rearm([]);
    expect(t.queries).toHaveLength(1);
    expect(t.telegram.notifyPlatform).not.toHaveBeenCalled();
  });
});
