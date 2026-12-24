import { Logger } from '@nestjs/common';
import { HandoffNoticesService } from './handoff-notices.service';

const PARAMS = { tenantId: 't1', conversationId: 'c1', customerName: 'Олена', reason: 'complaint', lastMessage: 'Де монтаж?', summary: 'Незадоволена' };
const { tenantId: _t, conversationId: _c, ...NOTICE } = PARAMS;

function setup(opts: { chats?: string[]; reaches?: boolean; configured?: boolean; worker?: boolean; due?: unknown[]; dbDown?: boolean } = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const order: string[] = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql: sql.replace(/\s+/g, ' '), params });
      if (opts.dbDown) throw new Error('db down');
      if (sql.includes('SET handoff_notice = $3')) {
        order.push('kept');
        return [[{ token: 'kept-1' }], 1];
      }
      if (sql.includes('FOR UPDATE SKIP LOCKED')) return [opts.due ?? [], (opts.due ?? []).length];
      return [[], 0];
    }),
  };
  const telegram = {
    configured: () => opts.configured ?? true,
    chatIdsFor: jest.fn(async () => opts.chats ?? ['111']),
    notifyHandoff: jest.fn(async (_params: unknown, _at?: Date) => {
      order.push('sent');
      return opts.reaches ?? true;
    }),
  };
  const alerts = { undelivered: jest.fn(async (_report: Record<string, unknown>) => undefined) };
  const service = new HandoffNoticesService(dataSource as never, telegram as never, alerts as never, { get: () => opts.worker ?? true } as never);
  const cleared = () => queries.filter((q) => q.sql.includes('handoff_notice_due_at = $2::timestamptz')).map((q) => q.params);
  return { service, queries, telegram, alerts, order, cleared };
}

beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

describe('HandoffNoticesService', () => {
  it('keeps the notice before it sends it, and clears it once a chat has it', async () => {
    const t = setup();
    await t.service.send(PARAMS);
    expect(t.order).toEqual(['kept', 'sent']);
    expect(t.queries[0].params).toEqual(['c1', 't1', JSON.stringify(NOTICE)]);
    expect(t.telegram.notifyHandoff).toHaveBeenCalledWith(PARAMS, expect.any(Date));
    expect(t.cleared()).toEqual([['c1', 'kept-1']]);
  });

  it('leaves it owed when no chat got it', async () => {
    const t = setup({ reaches: false });
    await t.service.send(PARAMS);
    expect(t.cleared()).toEqual([]);
  });

  it('still sends when it could not be kept, and never throws', async () => {
    const t = setup({ dbDown: true });
    await expect(t.service.send(PARAMS)).resolves.toBeUndefined();
    expect(t.telegram.notifyHandoff).toHaveBeenCalledTimes(1);
  });

  it('owes nothing to a store with no Telegram chat, or without a bot', async () => {
    for (const none of [{ chats: [] }, { configured: false }]) {
      const t = setup(none);
      await t.service.send(PARAMS);
      expect(t.queries).toEqual([]);
      expect(t.telegram.notifyHandoff).not.toHaveBeenCalled();
    }
  });

  it('tries the owed ones again with the time of the handoff, after dropping those that no longer matter', async () => {
    const at = new Date('2026-12-24T10:00:00Z');
    const due = [{ id: 'c1', tenant_id: 't1', handoff_notice: NOTICE, handoff_notice_at: at, token: 'again-1' }];
    const t = setup({ due });
    await t.service.tick();
    expect(t.queries[0].sql).toContain('c.status <> $1');
    expect(t.queries[0].params).toEqual(['human_in_control', 48, 'manager']);
    expect(t.telegram.notifyHandoff).toHaveBeenCalledWith(PARAMS, at);
    expect(t.cleared()).toEqual([['c1', 'again-1']]);

    const down = setup({ due, reaches: false });
    await down.service.tick();
    expect(down.cleared()).toEqual([]);
    expect(down.alerts.undelivered).toHaveBeenCalledWith({ tenantId: 't1', what: 'Сповіщення про звернення', since: at });

    const off = setup({ due, worker: false });
    await off.service.tick();
    expect(off.queries).toEqual([]);
  });
});
