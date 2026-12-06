import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MAX_NEVER_ANSWER, NeverAnswerList } from './never-answer-list';

/** A store row as the list reads it, and the writes it gets back. */
function setup(row: { flow_config: unknown; agent_profile: string | null } | null) {
  const writes: Array<{ tenantId: string; flow: Record<string, unknown> }> = [];
  const query = jest.fn(async (sql: string, params: unknown[]) => {
    if (sql.startsWith('SELECT')) {
      expect(sql).toContain('FOR UPDATE');
      return row ? [row] : [];
    }
    writes.push({ tenantId: params[0] as string, flow: JSON.parse(params[1] as string) });
    return [];
  });
  const dataSource = { transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn({ query })) };
  return { list: new NeverAnswerList(dataSource as never), writes, query };
}

const agency = (neverAnswer: unknown, extra: Record<string, unknown> = {}) => ({
  agent_profile: 'agency',
  flow_config: { conversationIdleHours: 24, agency: { services: [{ key: 'tiktok' }], engagement: { neverAnswer, replyDelaySeconds: 30 }, ...extra } },
});

describe('NeverAnswerList', () => {
  it('adds a name as «@name», changing nothing else in the settings', async () => {
    const { list, writes } = setup(agency(['@team.olya']));
    expect(await list.add('t1', 'Olena.Cafe')).toEqual({ names: ['@team.olya', '@olena.cafe'] });
    expect(writes).toEqual([
      {
        tenantId: 't1',
        flow: {
          conversationIdleHours: 24,
          agency: { services: [{ key: 'tiktok' }], engagement: { neverAnswer: ['@team.olya', '@olena.cafe'], replyDelaySeconds: 30 } },
        },
      },
    ]);
  });

  it('never lists a name twice, however it was written', async () => {
    for (const written of ['olena.cafe', '@Olena.Cafe', 'https://www.instagram.com/olena.cafe/?igsh=abc']) {
      const { list, writes } = setup(agency([written]));
      expect(await list.add('t1', '@olena.cafe')).toEqual({ names: [written] });
      expect(writes).toEqual([]);
    }
  });

  it('removes every way the name was written, and nothing else', async () => {
    const { list, writes } = setup(agency(['@olena.cafe', 'https://instagram.com/olena.cafe', '@team.olya']));
    expect(await list.remove('t1', 'olena.cafe')).toEqual({ names: ['@team.olya'] });
    expect(writes[0].flow.agency).toMatchObject({ engagement: { neverAnswer: ['@team.olya'], replyDelaySeconds: 30 } });

    const absent = setup(agency(['@team.olya']));
    expect(await absent.list.remove('t1', 'olena.cafe')).toEqual({ names: ['@team.olya'] });
    expect(absent.writes).toEqual([]);
  });

  it('keeps the list on its own for a store with no agency settings yet', async () => {
    const { list, writes } = setup({ agent_profile: 'agency', flow_config: null });
    expect(await list.add('t1', 'olena.cafe')).toEqual({ names: ['@olena.cafe'] });
    expect(writes[0].flow).toEqual({ agency: { engagement: { neverAnswer: ['@olena.cafe'] } } });
  });

  it('refuses what is not a username, a full list, a shop and a missing store', async () => {
    for (const bad of ['', '   ', 'olena cafe', 'a'.repeat(31), 'олена', 42, undefined]) {
      await expect(setup(agency([])).list.add('t1', bad)).rejects.toBeInstanceOf(BadRequestException);
    }
    const full = Array.from({ length: MAX_NEVER_ANSWER }, (_, i) => `@name${i}`);
    const err = await setup(agency(full)).list.add('t1', 'olena.cafe').catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ details: { reason: 'list_full' } });

    const shop = await setup({ agent_profile: 'shop', flow_config: {} }).list.add('t1', 'olena.cafe').catch((e) => e);
    expect(shop.getResponse()).toMatchObject({ details: { reason: 'not_agency' } });
    await expect(setup(null).list.add('t1', 'olena.cafe')).rejects.toBeInstanceOf(NotFoundException);
  });
});
