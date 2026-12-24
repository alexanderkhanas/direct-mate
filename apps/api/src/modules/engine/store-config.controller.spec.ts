import { BadRequestException } from '@nestjs/common';
import { StoreConfigController } from './store-config.controller';
import { StoreConfigService } from './store-config.service';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { DEMO_AGENCY_CONFIG } from '../../scripts/seed/knowledge/demo-agency';

/** Held drafts (hybrid mode): nothing to cancel in these tests. */
const DRAFTS = { cancelForStore: jest.fn(async () => 0) };

const OWNER: JwtPayload = { sub: 'u1', email: 'o@shop.ua', role: 'owner', tenantId: 't1' };
const SUPERADMIN: JwtPayload = { ...OWNER, role: 'superadmin' };

function setup(mode: string, missing: string[] = [], perms: { read?: boolean; reply?: boolean } = {}) {
  const config = { tenantId: 't1', operatingMode: mode, learningStartedAt: null };
  const repo = {
    findOne: jest.fn(async () => config),
    create: jest.fn((row) => row),
    save: jest.fn(async (row) => row),
    manager: {
      query: jest.fn(async (sql: string) =>
        sql.includes('direct_read_allowed_at')
          ? [{ read: perms.read ?? true, reply: perms.reply ?? true }]
          : [{ name: 'Alta', slug: 'alta' }],
      ),
    },
  };
  const readiness = { check: jest.fn(async () => ({ ready: missing.length === 0, missing })) };
  const telegram = { notifyPlatform: jest.fn(async () => undefined) };
  const onboarding = { markCompleted: jest.fn(async () => undefined) };
  const subscriptions = { startTrial: jest.fn(async () => undefined) };
  const storeConfig = new StoreConfigService(
    repo as never,
    readiness as never,
    telegram as never,
    onboarding as never,
    subscriptions as never,
    {} as never,
    DRAFTS as never,
  );
  const controller = new StoreConfigController(repo as never, storeConfig);
  return { controller, repo, readiness, telegram, subscriptions };
}

describe('StoreConfigController go-live', () => {
  it("refuses to turn on a store that isn't ready, and says what's missing", async () => {
    const { controller, repo } = setup('paused', ['products', 'knowledge']);
    const err = await controller.updateConfig(OWNER, { operatingMode: 'active' }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ details: { missing: ['products', 'knowledge'] } });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('turns on a ready store, starts its free trial and tells the founder', async () => {
    const { controller, telegram, subscriptions } = setup('paused');
    const saved = await controller.updateConfig(OWNER, { operatingMode: 'active' });
    expect(saved.operatingMode).toBe('active');
    expect(subscriptions.startTrial).toHaveBeenCalledWith('t1');
    await new Promise((r) => setImmediate(r));
    expect(telegram.notifyPlatform).toHaveBeenCalledWith(expect.stringContaining('Alta'));
  });

  it('lets a superadmin turn on any store', async () => {
    const { controller, readiness } = setup('paused', ['instagram']);
    await expect(controller.updateConfig(SUPERADMIN, { operatingMode: 'active' })).resolves.toMatchObject({
      operatingMode: 'active',
    });
    expect(readiness.check).not.toHaveBeenCalled();
  });

  it("refuses active mode without the owner's reply permission, even for a superadmin", async () => {
    for (const user of [OWNER, SUPERADMIN]) {
      const { controller, repo, subscriptions } = setup('paused', [], { reply: false });
      const err = await controller.updateConfig(user, { operatingMode: 'active' }).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ details: { missing: ['reply_permission'] } });
      expect(repo.save).not.toHaveBeenCalled();
      expect(subscriptions.startTrial).not.toHaveBeenCalled();
    }
  });

  it("refuses learning mode without the owner's read permission; pausing needs none", async () => {
    const { controller, repo } = setup('paused', [], { read: false, reply: false });
    const err = await controller.updateConfig(OWNER, { operatingMode: 'learning' }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ details: { missing: ['read_permission'] } });
    await controller.updateConfig(OWNER, { operatingMode: 'paused' });
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it('allows learning and pausing without the checks, and rejects unknown modes', async () => {
    const { controller, readiness } = setup('paused', ['instagram']);
    await controller.updateConfig(OWNER, { operatingMode: 'learning' });
    await controller.updateConfig(OWNER, { operatingMode: 'paused' });
    expect(readiness.check).not.toHaveBeenCalled();
    await expect(controller.updateConfig(OWNER, { operatingMode: 'live' as never })).rejects.toThrow(BadRequestException);
  });
});

/** A store with `flow_config` siblings an agency save must leave alone. */
function agencyStore(agentProfile: string, agency: unknown = structuredClone(DEMO_AGENCY_CONFIG)) {
  const config = {
    tenantId: 't1',
    operatingMode: 'learning',
    learningStartedAt: null,
    agentProfile,
    knowledgeDoc: 'Notes',
    flowConfig: {
      sizing: { advice: 'consult' },
      commentHandling: { enabled: false },
      historyImport: { conversations: 10 },
      ...(agency !== undefined && { agency }),
    } as Record<string, unknown>,
  };
  const repo = {
    findOne: jest.fn(async () => config),
    create: jest.fn((row) => row),
    save: jest.fn(async (row) => row),
    manager: { query: jest.fn() },
  };
  const storeConfig = new StoreConfigService(repo as never, {} as never, {} as never, {} as never, {} as never, {} as never, DRAFTS as never);
  return { controller: new StoreConfigController(repo as never, storeConfig), repo, config };
}

/** The demo config as the admin sends it: a service added without a key, untrimmed text. */
function editedDemo() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const agency: any = structuredClone(DEMO_AGENCY_CONFIG);
  agency.services[0].title = '  Ведення TikTok під ключ  ';
  agency.services.push({ title: 'Ведення Threads', prices: 'від 9 000 грн на місяць', summary: 'Пости й відповіді.' });
  return agency;
}

describe('StoreConfigController and the agency settings', () => {
  it('refuses an invalid agency config with each field error, and saves nothing', async () => {
    const { controller, repo } = agencyStore('agency');
    const agency = editedDemo();
    agency.services[1].prices = 'x'.repeat(801);
    agency.hiring.formUrl = 'http://example.com/form';
    const err = await controller.updateConfig(OWNER, { flowConfig: { agency } }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    const paths = (err.getResponse() as { details: { agency: Array<{ path: string }> } }).details.agency.map((i) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['services.1.prices', 'hiring.formUrl']));
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('saves a service without its prices or summary: a draft the agent leaves out', async () => {
    const { controller } = agencyStore('agency');
    const agency = editedDemo();
    agency.services[6] = { title: 'Ведення Threads', prices: '', summary: '' };
    const saved = await controller.updateConfig(OWNER, { flowConfig: { agency } });
    const flow = saved.flowConfig as { agency: { services: unknown[] } };
    expect(flow.agency.services[6]).toEqual({ key: 'vedennia_threads', title: 'Ведення Threads', aliases: [], prices: '', summary: '' });
  });

  it("replaces the agency config whole, parsed and with keys, and leaves flow_config's other keys alone", async () => {
    const { controller } = agencyStore('agency');
    const saved = await controller.updateConfig(OWNER, { flowConfig: { agency: editedDemo() } });
    const flow = saved.flowConfig as Record<string, unknown> & { agency: { services: Array<{ key: string; title: string }>; style: unknown } };
    expect(flow.sizing).toEqual({ advice: 'consult' });
    expect(flow.commentHandling).toEqual({ enabled: false });
    expect(flow.historyImport).toEqual({ conversations: 10 });
    expect(flow.agency.services[0]).toMatchObject({ key: 'tiktok', title: 'Ведення TikTok під ключ' });
    expect(flow.agency.services.at(-1)).toMatchObject({ key: 'vedennia_threads', title: 'Ведення Threads' });
    expect(flow.agency.style).toEqual({ questionsPerMessage: 2, announceAi: true });
  });

  it("won't clear an agency store's config; a shop may drop a leftover one", async () => {
    const agency = agencyStore('agency');
    const err = await agency.controller.updateConfig(OWNER, { flowConfig: { agency: null } }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(agency.repo.save).not.toHaveBeenCalled();

    const shop = agencyStore('shop');
    const saved = await shop.controller.updateConfig(OWNER, { flowConfig: { agency: null } });
    expect(saved.flowConfig).not.toHaveProperty('agency');
    expect(saved.flowConfig).toHaveProperty('sizing');
  });

  it("doesn't check the agency config when a save doesn't carry it, and never takes the profile from the body", async () => {
    const { controller, repo } = agencyStore('agency', { services: [] });
    const saved = await controller.updateConfig(OWNER, {
      knowledgeDoc: 'New notes',
      knowledgeDocBase: 'Notes',
      flowConfig: { conversationIdleHours: 12 },
      agentProfile: 'shop',
    } as never);
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(saved.knowledgeDoc).toBe('New notes');
    expect(saved.agentProfile).toBe('agency');
    expect((saved.flowConfig as Record<string, unknown>).agency).toEqual({ services: [] });
  });

  it("merges a notes Save with what the team's answers changed since the owner began editing, line by line", async () => {
    // The owner began from «Notes»; meanwhile the team's answer №7 was added.
    const { controller, repo } = agencyStore('agency');
    const stored = (await repo.findOne()) as { knowledgeDoc: string };
    stored.knowledgeDoc = 'Notes\n\n# Відповіді команди\n- №7 · Сім';
    const saved = await controller.updateConfig(OWNER, { knowledgeDoc: 'Notes, edited', knowledgeDocBase: 'Notes' } as never);
    expect(saved.knowledgeDoc).toBe('Notes, edited\n\n# Відповіді команди\n- №7 · Сім');

    // Nothing changed meanwhile: the text as sent; empty clears.
    const plain = agencyStore('agency').controller;
    expect((await plain.updateConfig(OWNER, { knowledgeDoc: 'Mine', knowledgeDocBase: 'Notes' } as never)).knowledgeDoc).toBe('Mine');
    expect((await plain.updateConfig(OWNER, { knowledgeDoc: '  ', knowledgeDocBase: 'Mine' } as never)).knowledgeDoc).toBeNull();
  });

  it("refuses an agency's notes sent without the text the edit began from; a shop's form sends none", async () => {
    const agency = agencyStore('agency');
    for (const knowledgeDoc of ['', 'Only mine']) {
      const err = await agency.controller.updateConfig(OWNER, { knowledgeDoc } as never).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
    }
    expect(agency.repo.save).not.toHaveBeenCalled();
    expect(((await agency.repo.findOne()) as { knowledgeDoc: string }).knowledgeDoc).toBe('Notes');

    const shop = agencyStore('shop').controller;
    expect((await shop.updateConfig(OWNER, { knowledgeDoc: 'Only mine' } as never)).knowledgeDoc).toBe('Only mine');
    expect((await shop.updateConfig(OWNER, { knowledgeDoc: '  ' } as never)).knowledgeDoc).toBeNull();
  });

  it("marks a broken stored config for an agency store's admin, and adds nothing for a shop", async () => {
    const broken = await agencyStore('agency', { services: [] }).controller.getConfig(OWNER);
    expect(broken).toHaveProperty('agencyIssues');
    expect((broken as { agencyIssues: Array<{ path: string }> }).agencyIssues.map((i) => i.path)).toContain('services');

    const valid = await agencyStore('agency').controller.getConfig(OWNER);
    expect(valid).toHaveProperty('agencyIssues', []);

    const shop = await agencyStore('shop').controller.getConfig(OWNER);
    expect(shop).not.toHaveProperty('agencyIssues');
  });
});
