import { Logger } from '@nestjs/common';
import type { OwedCard } from '../leads/lead-brief.service';
import { LeadCardsService } from './lead-cards.service';

const CARD = [{ chatId: '111', messageId: 501 }];
const BUTTONS = [{ text: 'Не лід — не відповідати', data: 'eg:m:u1' }];
const SETTINGS = { profile: 'agency', timezone: 'Europe/Kyiv', agencyConfig: null } as never;

function owed(over: Partial<OwedCard> = {}): OwedCard {
  return {
    brief: {
      id: 'b1',
      conversationId: 'c1',
      kind: 'client',
      status: 'submitted',
      services: ['tiktok'],
      answers: { goal: 'продажі' },
      referral: false,
      contact: { telegram: '@olena', phone: null, name: null, instagramOk: false },
      preferredCallTime: null,
      summary: null,
      detailsSent: [],
      submittedAt: new Date(),
    },
    tenantId: 't1',
    customerId: 'u1',
    posted: false,
    messages: [],
    changes: null,
    owedSince: new Date(),
    token: 'now',
    ...over,
  };
}
const added = (over: Partial<OwedCard> = {}) => owed({ posted: true, messages: CARD, changes: { answers: { goal: 'продажі' } }, ...over });

function setup(opts: {
  /** What each claim returns, in order; then null. */
  claims?: Array<OwedCard | null>;
  settled?: boolean[];
  cardReaches?: boolean;
  editReaches?: boolean;
  additionReaches?: boolean;
  worker?: boolean;
  configured?: boolean;
  due?: Array<{ id: string; tenantId: string }>;
} = {}) {
  const claims = [...(opts.claims ?? [owed()])];
  const settled = [...(opts.settled ?? [])];
  const leads = {
    owedCardsIn: jest.fn(async (_t: string, _c: string) => ['b1']),
    owedCards: jest.fn(async () => opts.due ?? []),
    giveUpCards: jest.fn(async (): Promise<string[]> => []),
    claimCard: jest.fn(async (_id: string) => claims.shift() ?? null),
    cardPosted: jest.fn(async (_id: string, _messages: unknown) => undefined),
    cardSettled: jest.fn(async (_id: string, _token: string) => settled.shift() ?? true),
  };
  const telegram = {
    configured: () => opts.configured ?? true,
    notifyLead: jest.fn(async (..._args: unknown[]) => (opts.cardReaches === false ? [] : CARD)),
    leadCardMessage: jest.fn((..._args: unknown[]) => 'CARD'),
    updateLeadCard: jest.fn(async (..._args: unknown[]) => opts.editReaches ?? true),
    notifyLeadUpdate: jest.fn(async (..._args: unknown[]) => opts.additionReaches ?? true),
  };
  const alerts = { undelivered: jest.fn(async (_report: Record<string, unknown>) => undefined) };
  const load = jest.fn(async (_tenantId: string) => SETTINGS);
  const service = new LeadCardsService(
    { query: async () => [{ full_name: 'Олена', username: 'olena.cafe' }] } as never,
    leads as never,
    { load } as never,
    telegram as never,
    alerts as never,
    { get: () => opts.worker ?? true } as never,
  );
  return { service, leads, telegram, alerts, load, sync: () => service.syncConversation('t1', 'c1', SETTINGS) };
}

beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

describe('LeadCardsService', () => {
  it('sends the card with «Не лід» under it, keeps where it went, and owes nothing more', async () => {
    const t = setup();
    await t.sync();
    expect(t.leads.owedCardsIn).toHaveBeenCalledWith('t1', 'c1');
    expect(t.telegram.notifyLead).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 't1', conversationId: 'c1', kind: 'client', customerName: 'Олена @olena.cafe' }),
      BUTTONS,
      {},
    );
    expect(t.leads.cardPosted).toHaveBeenCalledWith('b1', CARD);
    expect(t.leads.cardSettled).toHaveBeenCalledWith('b1', 'now');
    expect(t.alerts.undelivered).not.toHaveBeenCalled();
  });

  it('keeps a card that reached no chat owed, and says so to the alerts', async () => {
    const card = owed({ owedSince: new Date('2026-12-24T10:00:00Z') });
    const t = setup({ claims: [card], cardReaches: false });
    await t.sync();
    expect(t.leads.cardPosted).not.toHaveBeenCalled();
    expect(t.leads.cardSettled).not.toHaveBeenCalled();
    expect(t.alerts.undelivered).toHaveBeenCalledWith({ tenantId: 't1', what: 'Картка ліда', since: card.owedSince });
  });

  it('says when the brief came, on a card that goes out late', async () => {
    const card = owed();
    card.brief.submittedAt = new Date(Date.now() - 45 * 60 * 1000);
    const t = setup({ claims: [card] });
    await t.sync();
    expect(t.telegram.notifyLead).toHaveBeenCalledWith(expect.anything(), BUTTONS, { lateSince: expect.stringMatching(/^\d\d\.\d\d, \d\d:\d\d$/) });
  });

  it('edits an addition into the card, with «Не лід» kept, and a line under it', async () => {
    const t = setup({ claims: [added()] });
    await t.sync();
    expect(t.telegram.leadCardMessage).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'c1' }), {
      updatedAt: expect.stringMatching(/^\d\d:\d\d$/),
    });
    expect(t.telegram.updateLeadCard).toHaveBeenCalledWith(
      CARD,
      'CARD',
      BUTTONS,
      expect.objectContaining({ answers: [expect.objectContaining({ value: 'продажі' })] }),
    );
    expect(t.telegram.notifyLeadUpdate).not.toHaveBeenCalled();
    expect(t.telegram.notifyLead).not.toHaveBeenCalled();
    expect(t.leads.cardSettled).toHaveBeenCalledTimes(1);
  });

  it("sends the addition on its own when the card's messages weren't kept, or it can't be edited", async () => {
    const unkept = setup({ claims: [added({ messages: [] })] });
    await unkept.sync();
    expect(unkept.telegram.updateLeadCard).not.toHaveBeenCalled();
    expect(unkept.telegram.notifyLeadUpdate).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 't1', conversationId: 'c1' }));

    const gone = setup({ claims: [added()], editReaches: false });
    await gone.sync();
    expect(gone.telegram.notifyLeadUpdate).toHaveBeenCalledTimes(1);
    expect(gone.leads.cardSettled).toHaveBeenCalledTimes(1);

    const down = setup({ claims: [added()], editReaches: false, additionReaches: false });
    await down.sync();
    expect(down.leads.cardSettled).not.toHaveBeenCalled();
    expect(down.alerts.undelivered).toHaveBeenCalledTimes(1);
  });

  it('sends what the contact added while the card was being sent right after it', async () => {
    const t = setup({ claims: [owed(), added()], settled: [false, true] });
    await t.sync();
    expect(t.telegram.notifyLead).toHaveBeenCalledTimes(1);
    expect(t.telegram.updateLeadCard).toHaveBeenCalledTimes(1);
  });

  it("doesn't send one card twice at once", async () => {
    const t = setup({ claims: [owed(), owed()] });
    await Promise.all([t.sync(), t.sync()]);
    expect(t.telegram.notifyLead).toHaveBeenCalledTimes(1);
  });

  it('never fails the turn it follows', async () => {
    const t = setup();
    t.leads.owedCardsIn.mockRejectedValue(new Error('db down'));
    await expect(t.sync()).resolves.toBeUndefined();
  });

  it('tries again what reached no chat, every store with its own settings, one failure not stopping the rest', async () => {
    const t = setup({ claims: [owed()], due: [{ id: 'b0', tenantId: 't0' }, { id: 'b1', tenantId: 't1' }] });
    t.leads.claimCard.mockRejectedValueOnce(new Error('db'));
    await t.service.tick();
    expect(t.leads.giveUpCards).toHaveBeenCalledTimes(1);
    expect(t.load.mock.calls).toEqual([['t0'], ['t1']]);
    expect(t.telegram.notifyLead).toHaveBeenCalledTimes(1);

    for (const off of [{ worker: false }, { configured: false }]) {
      const u = setup({ ...off, due: [{ id: 'b1', tenantId: 't1' }] });
      await u.service.tick();
      expect(u.leads.owedCards).not.toHaveBeenCalled();
    }
  });
});
