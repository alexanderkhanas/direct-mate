import { generateKeyPairSync, createSign } from 'crypto';
import { BillingService } from './billing.service';
import { BillingPayment } from './entities/billing-payment.entity';
import { BillingSubscription } from './entities/billing-subscription.entity';
import { SubscriptionPlanConfig } from './entities/subscription-plan-config.entity';
import { SubscriptionPlan } from './entities/subscription-plan.entity';
import { MonoPaymentService, MonoSubscription } from './mono-payment.service';
import { SubscriptionsController } from './subscriptions.controller';

type Row = Record<string, any>;
const DAY = 86_400_000;

/** Just enough of TypeORM: equality lookups over arrays. */
function database(tables: Map<unknown, Row[]>) {
  let ids = 0;
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => row[key] === value);
  const getRepository = (entity: unknown) => {
    const rows = tables.get(entity)!;
    const add = (values: Row) => {
      const id = `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
      const row: Row = { id, createdAt: new Date(), notified: [], status: 'pending', paidUntil: null, cancelOwedSince: null, checkedAt: null, monoSubscriptionId: null, ...values };
      rows.push(row);
      return { ...row };
    };
    return {
      find: async ({ where }: { where: Row }) => rows.filter((row) => matches(row, where)).map((row) => ({ ...row })),
      findOne: async ({ where }: { where: Row }) => {
        const row = rows.find((r) => matches(r, where));
        return row ? { ...row } : null;
      },
      create: (values: Row) => values,
      save: async (values: Row) => add(values),
      insert: async (values: Row) => void add(values),
      update: async (where: string | Row, patch: Row) => {
        for (const row of rows) if (typeof where === 'string' ? row.id === where : matches(row, where)) Object.assign(row, patch);
      },
    };
  };
  const query = async (sql: string, params: any[]) => {
    if (sql.includes('array_append')) {
      const row = tables.get(BillingSubscription)!.find((r) => r.id === params[0])!;
      if (row.notified.includes(params[1])) return [[], 0];
      row.notified.push(params[1]);
      return [[{ id: row.id }], 1];
    }
    if (sql.includes('SELECT name FROM tenants')) return [{ name: 'Агенція' }];
    return [];
  };
  const manager = { getRepository, query };
  return { manager, query, transaction: async (work: (m: typeof manager) => unknown) => work(manager) };
}

function setup() {
  const plans: Row[] = [{ id: 'p1', tenantId: 't1', planType: 'trial', status: 'active', monoSubscriptionId: null, currentPeriodEnd: null }];
  const subs: Row[] = [];
  const payments: Row[] = [];
  const configs: Row[] = [
    { planType: 'starter', displayName: 'Starter', price: 469900, currency: 980, conversationLimit: 1000, isActive: true },
    { planType: 'professional', displayName: 'Professional', price: 699900, currency: 980, conversationLimit: 3000, isActive: true },
  ];
  /** Mono's side, by subscription id. */
  const atMono: Record<string, MonoSubscription> = {};
  let made = 0;
  const mono = {
    available: true,
    createSubscription: jest.fn(async (_params: { webhook: unknown }) => {
      const subscriptionId = `m${++made}`;
      atMono[subscriptionId] = { status: 'pending', nextChargeAt: null, payments: [] };
      return { subscriptionId, pageUrl: `https://pay.monobank.ua/${subscriptionId}` };
    }),
    readSubscription: jest.fn(async (id: string) => atMono[id]),
    cancelSubscription: jest.fn(async (id: string) => void (atMono[id].status = 'cancelled')),
    removeSubscription: jest.fn(async (id: string) => void (atMono[id].status = 'removed')),
  };
  const telegram = { sendToTenant: jest.fn(async (_t: string, _m: string) => undefined), notifyPlatform: jest.fn(async (_m: string) => true) };
  const subscriptions = {
    invalidateCache: jest.fn(),
    createTrialForTenant: jest.fn(async () => plans[0]),
    getPlanConfig: jest.fn(async (type: string) => configs.find((c) => c.planType === type) ?? null),
  };
  const settings: Record<string, unknown> = {
    'app.baseUrl': 'https://directmate.app',
    'app.adminUrl': 'https://platform.directmate.app',
    'billing.workerEnabled': true,
  };
  const db = database(
    new Map<unknown, Row[]>([
      [SubscriptionPlan, plans],
      [BillingSubscription, subs],
      [BillingPayment, payments],
      [SubscriptionPlanConfig, configs],
    ]),
  );
  const service = new BillingService(
    db as never,
    mono as never,
    subscriptions as never,
    telegram as never,
    { get: (key: string) => settings[key] } as never,
  );
  const pay = (id: string, chargedAt = new Date(), status = 'success') => {
    atMono[id].status = 'active';
    atMono[id].payments.push({ status, amount: 469900, currency: 980, chargedAt });
    if (status === 'success') atMono[id].nextChargeAt = new Date(chargedAt.getTime() + 30 * DAY);
  };
  const said = (mock: jest.Mock) => mock.mock.calls.map((call) => String(call[call.length - 1])).join('\n');
  return { service, plan: plans[0], subs, payments, atMono, mono, telegram, pay, said, settings };
}

/** A store on Starter, paid now. */
async function onStarter() {
  const t = setup();
  await t.service.checkout('t1', 'starter');
  t.pay('m1');
  await t.service.sync(t.subs[0].id);
  return t;
}

describe('BillingService — paying', () => {
  it('opens a payment page and leaves the plan alone until it is paid', async () => {
    const t = setup();
    expect(await t.service.checkout('t1', 'starter')).toEqual({ pageUrl: 'https://pay.monobank.ua/m1' });
    const url = `https://directmate.app/api/subscriptions/webhook`;
    expect(t.mono.createSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 469900,
        webhook: { chargeUrl: `${url}/charge?ref=${t.subs[0].id}`, statusUrl: `${url}/status?ref=${t.subs[0].id}` },
      }),
    );
    await t.service.sync(t.subs[0].id);
    expect(t.plan).toMatchObject({ planType: 'trial', status: 'active', monoSubscriptionId: null });
  });

  it('puts the store on the plan at the first payment, says so once, and does nothing when asked again', async () => {
    const t = await onStarter();
    expect(t.plan).toMatchObject({ planType: 'starter', status: 'active', conversationLimit: 1000, monoSubscriptionId: 'm1' });
    expect(t.plan.currentPeriodEnd).toEqual(t.atMono.m1.nextChargeAt);
    await t.service.sync(t.subs[0].id);
    await t.service.onWebhook(t.subs[0].id, undefined);
    expect(t.payments).toHaveLength(1);
    expect(t.telegram.sendToTenant).toHaveBeenCalledTimes(1);
    expect(t.telegram.notifyPlatform).toHaveBeenCalledTimes(1);
    expect(t.said(t.telegram.notifyPlatform)).toMatch(/Нова оплата: «Агенція», Starter, 4\s699 грн/);
  });

  it('counts one charge once while its status changes', async () => {
    const t = setup();
    await t.service.checkout('t1', 'starter');
    const chargedAt = new Date();
    t.atMono.m1.payments = [{ status: 'new', amount: 469900, currency: 980, chargedAt }];
    await t.service.sync(t.subs[0].id);
    expect(t.plan.planType).toBe('trial');
    t.atMono.m1 = { status: 'active', nextChargeAt: null, payments: [{ status: 'success', amount: 469900, currency: 980, chargedAt }] };
    await t.service.sync(t.subs[0].id);
    expect(t.payments).toHaveLength(1);
    expect(t.payments[0].status).toBe('success');
    expect(t.plan.planType).toBe('starter');
  });

  it('moves the paid month on at a renewal', async () => {
    const t = await onStarter();
    const next = t.atMono.m1.nextChargeAt!;
    t.pay('m1', next);
    await t.service.sync(t.subs[0].id);
    expect(t.plan.currentPeriodEnd).toEqual(new Date(next.getTime() + 30 * DAY));
    expect(t.said(t.telegram.notifyPlatform)).toContain('Продовження');
    expect(t.telegram.sendToTenant).toHaveBeenCalledTimes(1);
  });

  it('refuses a plan already paid for, an unknown one, and any without a key', async () => {
    const t = await onStarter();
    await expect(t.service.checkout('t1', 'starter')).rejects.toMatchObject({ response: { details: { code: 'already_on_plan' } } });
    await expect(t.service.checkout('t1', 'trial')).rejects.toMatchObject({ response: { details: { code: 'unknown_plan' } } });
    t.mono.available = false;
    await expect(t.service.checkout('t1', 'professional')).rejects.toMatchObject({ response: { details: { code: 'payments_unavailable' } } });
  });

  it('gives Mono no webhook address in development', async () => {
    const t = setup();
    t.settings['app.baseUrl'] = 'http://localhost:3000';
    await t.service.checkout('t1', 'starter');
    expect(t.mono.createSubscription.mock.calls[0][0].webhook).toBeNull();
  });
});

describe('BillingService — changing plan', () => {
  it('keeps the paid plan while the new checkout is open, then switches and stops the old charges', async () => {
    const t = await onStarter();
    await t.service.checkout('t1', 'professional');
    await t.service.sync(t.subs[1].id);
    expect(t.plan).toMatchObject({ planType: 'starter', monoSubscriptionId: 'm1' });
    expect(t.mono.cancelSubscription).not.toHaveBeenCalled();

    t.pay('m2');
    await t.service.sync(t.subs[1].id);
    expect(t.plan).toMatchObject({ planType: 'professional', conversationLimit: 3000, monoSubscriptionId: 'm2', status: 'active' });
    expect(t.mono.cancelSubscription).toHaveBeenCalledWith('m1');
    expect(t.subs[0]).toMatchObject({ status: 'cancelled', cancelOwedSince: null });
    // The old one's end is no news for the store's plan.
    await t.service.sync(t.subs[0].id);
    expect(t.plan).toMatchObject({ planType: 'professional', status: 'active' });
  });

  it('goes on trying when Mono refuses to stop the old one, and tells us once a day', async () => {
    const t = await onStarter();
    await t.service.checkout('t1', 'professional');
    t.pay('m2');
    t.mono.cancelSubscription.mockRejectedValue(new Error('500'));
    await t.service.sync(t.subs[1].id);
    expect(t.subs[0].cancelOwedSince).toBeInstanceOf(Date);
    await t.service.check(new Date());
    expect(t.said(t.telegram.notifyPlatform).match(/Не вдається скасувати/g)).toHaveLength(1);

    t.mono.cancelSubscription.mockImplementation(async (id: string) => void (t.atMono[id].status = 'cancelled'));
    await t.service.check(new Date());
    expect(t.subs[0]).toMatchObject({ status: 'cancelled', cancelOwedSince: null });
  });

  it('reports a charge of the replaced subscription and leaves the plan alone', async () => {
    const t = await onStarter();
    await t.service.checkout('t1', 'professional');
    t.pay('m2');
    t.mono.cancelSubscription.mockRejectedValueOnce(new Error('500'));
    await t.service.sync(t.subs[1].id);
    t.pay('m1', new Date(Date.now() + 30 * DAY));
    await t.service.sync(t.subs[0].id);
    expect(t.said(t.telegram.notifyPlatform)).toContain('Списання за старою підпискою');
    expect(t.plan).toMatchObject({ planType: 'professional', monoSubscriptionId: 'm2' });
  });

  it('closes an earlier payment page nobody paid', async () => {
    const t = setup();
    await t.service.checkout('t1', 'starter');
    await t.service.checkout('t1', 'professional');
    expect(t.mono.removeSubscription).toHaveBeenCalledWith('m1');
    expect(t.subs[0].status).toBe('expired');
  });
});

describe('BillingService — cancelling', () => {
  it('stops the charges and keeps the paid month', async () => {
    const t = await onStarter();
    const until = t.plan.currentPeriodEnd;
    await t.service.cancel('t1');
    expect(t.mono.cancelSubscription).toHaveBeenCalledWith('m1');
    expect(t.plan).toMatchObject({ status: 'cancelled', currentPeriodEnd: until });
    expect((await t.service.view('t1')).subscription).toBeNull();
  });

  it('cancels nothing when Mono refuses', async () => {
    const t = await onStarter();
    t.mono.cancelSubscription.mockRejectedValue(new Error('500'));
    await expect(t.service.cancel('t1')).rejects.toMatchObject({ response: { details: { code: 'mono_failed' } } });
    expect(t.plan.status).toBe('active');
    expect(t.subs[0].status).toBe('active');
  });

  it('takes a refusal for done when it was stopped already, in the mono app', async () => {
    const t = await onStarter();
    t.atMono.m1.status = 'cancelled';
    t.mono.cancelSubscription.mockRejectedValue(new Error('400'));
    await t.service.cancel('t1');
    expect(t.plan.status).toBe('cancelled');
  });

  it('has nothing to cancel on a trial', async () => {
    await expect(setup().service.cancel('t1')).rejects.toMatchObject({ response: { details: { code: 'nothing_to_cancel' } } });
  });

  it('lets a store be deleted only once its charges are stopped', async () => {
    const t = await onStarter();
    t.mono.cancelSubscription.mockRejectedValueOnce(new Error('500'));
    await expect(t.service.closeForDeletion('t1')).rejects.toMatchObject({ response: { details: { code: 'subscription_not_cancelled' } } });
    await t.service.closeForDeletion('t1');
    expect(t.subs[0].status).toBe('cancelled');
  });

  it('cancels a payment made for a store that no longer exists', async () => {
    const t = setup();
    await t.service.checkout('t1', 'starter');
    t.subs[0].tenantId = null;
    t.pay('m1');
    await t.service.sync(t.subs[0].id);
    expect(t.mono.cancelSubscription).toHaveBeenCalledWith('m1');
    expect(t.plan.planType).toBe('trial');
  });
});

describe('BillingService — the hourly check', () => {
  it('finds a payment whose webhook never came', async () => {
    const t = setup();
    await t.service.checkout('t1', 'starter');
    t.pay('m1');
    await t.service.tick();
    expect(t.plan.planType).toBe('starter');
  });

  it('tells the store once that a charge failed, and once that the agent stopped', async () => {
    const t = await onStarter();
    const due = t.plan.currentPeriodEnd as Date;
    t.atMono.m1.payments.push({ status: 'failure', amount: 469900, currency: 980, chargedAt: due });
    t.subs[0].paidUntil = due;
    await t.service.sync(t.subs[0].id);
    expect(t.plan.status).toBe('past_due');
    await t.service.check(new Date(due.getTime() + DAY));
    await t.service.check(new Date(due.getTime() + 4 * DAY));
    await t.service.check(new Date(due.getTime() + 5 * DAY));
    const store = t.said(t.telegram.sendToTenant);
    expect(store.match(/Не вдалося списати/g)).toHaveLength(1);
    expect(store.match(/оплата за DirectMate не надійшла/g)).toHaveLength(1);
  });

  it('reminds before a cancelled plan ends, and when it has', async () => {
    const t = await onStarter();
    const until = t.plan.currentPeriodEnd as Date;
    await t.service.cancel('t1');
    await t.service.check(new Date(until.getTime() - 10 * DAY));
    expect(t.telegram.sendToTenant).toHaveBeenCalledTimes(1);
    await t.service.check(new Date(until.getTime() - 2 * DAY));
    await t.service.check(new Date(until.getTime() + DAY));
    await t.service.check(new Date(until.getTime() + 2 * DAY));
    expect(t.telegram.sendToTenant).toHaveBeenCalledTimes(3);
  });

  it('gives up on a checkout nobody paid', async () => {
    const t = setup();
    await t.service.checkout('t1', 'starter');
    await t.service.check(new Date(Date.now() + 26 * 3_600_000));
    expect(t.subs[0].status).toBe('expired');
  });
});

describe('SubscriptionsController — who may pay, and signed webhooks', () => {
  const billing = { checkout: jest.fn(async () => ({ pageUrl: 'x' })), cancel: jest.fn(), onWebhook: jest.fn() };
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const mono = new MonoPaymentService({ get: () => 'test-key' } as never);
  const controller = new SubscriptionsController({} as never, billing as never, mono);
  const user = (over: Row = {}) => ({ sub: 'u1', tenantId: 't1', role: 'owner', ...over }) as never;
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify({ key: Buffer.from(pem).toString('base64') })));
  });
  afterEach(() => fetchSpy.mockRestore());

  it('lets only the owner pay and cancel', async () => {
    expect(() => controller.upgrade(user({ role: 'manager' }), { planType: 'starter' })).toThrow('Only the owner');
    expect(() => controller.upgrade(user({ imp: 'admin' }), { planType: 'starter' })).toThrow('viewing as the owner');
    await expect(controller.cancel(user({ imp: 'admin' }))).rejects.toThrow('viewing as the owner');
    await controller.upgrade(user(), { planType: 'starter' });
    expect(billing.checkout).toHaveBeenCalledTimes(1);
  });

  it('acts on a webhook Mono signed and refuses any other', async () => {
    const rawBody = Buffer.from('{"subscriptionId":"m1"}');
    const sign = createSign('SHA256').update(rawBody).sign(privateKey, 'base64');
    const req = (signature: string) => ({ headers: { 'x-sign': signature }, rawBody, body: JSON.parse(rawBody.toString()) }) as never;
    await controller.webhook('charge', 'ref-1', req(sign));
    expect(billing.onWebhook).toHaveBeenCalledWith('ref-1', 'm1');
    const forged = Buffer.from('{"subscriptionId":"m2"}');
    await expect(
      controller.webhook('charge', 'ref-1', { headers: { 'x-sign': sign }, rawBody: forged, body: {} } as never),
    ).rejects.toThrow('Invalid signature');
    await expect(controller.webhook('charge', 'ref-1', { headers: {}, rawBody, body: {} } as never)).rejects.toThrow('Missing signature');
    expect(billing.onWebhook).toHaveBeenCalledTimes(1);
  });
});
