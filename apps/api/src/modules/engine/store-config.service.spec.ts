import { StoreConfigService } from './store-config.service';
import type { StoreConfig } from './entities/store-config.entity';
import { DEMO_AGENCY_CONFIG } from '../../scripts/seed/knowledge/demo-agency';

/** Held drafts (hybrid mode): nothing to cancel in these tests. */
const DRAFTS = { cancelForStore: jest.fn(async () => 0) };

/** The mode rules with the permissions granted, and the store as ready as `readiness` says. */
function setup(readiness: { ready: boolean; missing: string[] } = { ready: true, missing: [] }) {
  const configRepo = { manager: { query: jest.fn(async () => [{ read: true, reply: true }]) } };
  const check = { check: jest.fn(async (_tenantId: string, _profile?: string) => readiness) };
  const service = new StoreConfigService(configRepo as never, check as never, {} as never, {} as never, {} as never, {} as never, DRAFTS as never);
  const config = (agentProfile: string | undefined, operatingMode: StoreConfig['operatingMode'] = 'paused') =>
    ({ tenantId: 't1', agentProfile, operatingMode, learningStartedAt: null, learningNotifiedAt: null }) as StoreConfig;
  return { service, config, readiness: check };
}

describe('StoreConfigService.applyMode and the agent profile', () => {
  it('turns on an agency store once it is ready for its profile (stage 3a), checked as an agency', async () => {
    const { service, config, readiness } = setup();
    const agency = config('agency');
    expect(await service.applyMode(agency, 'active')).toEqual({ ok: true, wentLive: true });
    expect(agency.operatingMode).toBe('active');
    expect(readiness.check).toHaveBeenCalledWith('t1', 'agency');
  });

  it('refuses an agency store without a Telegram chat or with broken settings, even for a superadmin', async () => {
    for (const missing of [['telegram'], ['agency_config'], ['instagram', 'agency_config', 'telegram']]) {
      const { service, config } = setup({ ready: false, missing });
      const agency = config('agency');
      expect(await service.applyMode(agency, 'active')).toEqual({ ok: false, missing });
      expect(await service.applyMode(agency, 'active', { skipGate: true })).toEqual({ ok: false, missing });
      expect(agency.operatingMode).toBe('paused');
    }
  });

  it('lets that store learn (drafts only) or pause, without the go-live check', async () => {
    const { service, config, readiness } = setup({ ready: false, missing: ['telegram'] });
    expect(await service.applyMode(config('agency'), 'learning')).toEqual({ ok: true, wentLive: false });
    expect(await service.applyMode(config('agency', 'learning'), 'paused')).toEqual({ ok: true, wentLive: false });
    expect(readiness.check).not.toHaveBeenCalled();
  });

  it('turns on a shop as before, and a store with no profile yet counts as a shop', async () => {
    const { service, config, readiness } = setup();
    expect(await service.applyMode(config('shop'), 'active')).toEqual({ ok: true, wentLive: true });
    expect(await service.applyMode(config(undefined), 'active')).toEqual({ ok: true, wentLive: true });
    expect(readiness.check).toHaveBeenCalledWith('t1', 'shop');
  });

  it("lets a superadmin turn on a shop that isn't ready, as before, and refuses the owner", async () => {
    const { service, config, readiness } = setup({ ready: false, missing: ['products'] });
    expect(await service.applyMode(config('shop'), 'active', { skipGate: true })).toEqual({ ok: true, wentLive: true });
    expect(readiness.check).not.toHaveBeenCalled();
    expect(await service.applyMode(config('shop'), 'active')).toEqual({ ok: false, missing: ['products'] });
  });

  it('turns on hybrid mode for an agency store like active: ready and with the reply permission (stage 6)', async () => {
    const { service, config, readiness } = setup();
    const agency = config('agency');
    expect(await service.applyMode(agency, 'hybrid')).toEqual({ ok: true, wentLive: true });
    expect(agency.operatingMode).toBe('hybrid');
    expect(readiness.check).toHaveBeenCalledWith('t1', 'agency');

    const notReady = setup({ ready: false, missing: ['telegram'] });
    expect(await notReady.service.applyMode(notReady.config('agency'), 'hybrid', { skipGate: true })).toEqual({ ok: false, missing: ['telegram'] });
  });

  it("refuses hybrid mode for a profile that can't hold replies: a shop", async () => {
    const { service, config, readiness } = setup();
    const shop = config('shop');
    expect(await service.applyMode(shop, 'hybrid')).toEqual({ ok: false, missing: ['hybrid_unavailable'] });
    expect(shop.operatingMode).toBe('paused');
    expect(readiness.check).not.toHaveBeenCalled();
  });

  it('moves between active and hybrid without going live again', async () => {
    const { service, config, readiness } = setup({ ready: false, missing: ['telegram'] });
    const agency = config('agency', 'active');
    expect(await service.applyMode(agency, 'hybrid')).toEqual({ ok: true, wentLive: false });
    expect(await service.applyMode(agency, 'active')).toEqual({ ok: true, wentLive: false });
    // The store was ready when it went live; it isn't checked again.
    expect(readiness.check).not.toHaveBeenCalled();
  });

  it("refuses a profile this build doesn't know", async () => {
    const { service, config } = setup();
    expect(await service.applyMode(config('florist'), 'active')).toEqual({ ok: false, missing: ['profile_not_live'] });
  });
});

/**
 * The superadmin's profile switch, against a fake store: `row` is what the state query reads, and the UPDATE moves
 * the profile (and pauses an active store that isn't ready for its new agent), as the SQL would. `ready`: what the
 * readiness check says about the new profile.
 */
function switchSetup(
  row: { agent_profile: string; operating_mode: string; agency?: unknown } | null,
  ready: { ready: boolean; missing: string[] } = { ready: false, missing: ['telegram'] },
) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const store = row && { conversations: 3, leads: 2, products: 0, agency: null, ...row };
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (sql.includes('FROM tenants t')) return store ? [{ ...store }] : [];
    if (sql.includes('UPDATE store_configs')) {
      const was = store!.operating_mode;
      store!.agent_profile = params[1] as string;
      if (!params[2] && (was === 'active' || was === 'hybrid')) store!.operating_mode = 'paused';
      return [[{ operating_mode: store!.operating_mode, was }], 1];
    }
    return [];
  });
  const configRepo = {
    manager: { query },
    findOne: jest.fn(async () => ({ tenantId: 't1' })),
    create: jest.fn((r) => r),
    save: jest.fn(async (r) => r),
  };
  const readiness = { check: jest.fn(async (_tenantId: string, _profile?: string) => ready) };
  const service = new StoreConfigService(configRepo as never, readiness as never, {} as never, {} as never, {} as never, {} as never, DRAFTS as never);
  return { service, statements, configRepo, readiness };
}

describe('StoreConfigService: the agent profile switch', () => {
  it('reports the profile, the mode, the state of the agency config and the counts, scoped to the tenant', async () => {
    const valid = await switchSetup({ agent_profile: 'agency', operating_mode: 'learning', agency: DEMO_AGENCY_CONFIG }).service.agentProfileState('t1');
    expect(valid).toEqual({
      agentProfile: 'agency',
      operatingMode: 'learning',
      agencyConfig: 'valid',
      counts: { conversations: 3, leads: 2, products: 0 },
    });
    const { service, statements } = switchSetup({ agent_profile: 'shop', operating_mode: 'active', agency: { services: [] } });
    expect((await service.agentProfileState('t1'))?.agencyConfig).toBe('invalid');
    expect(statements[0].params).toEqual(['t1']);
    expect(statements[0].sql).toContain("c.channel <> 'test'");
    expect((await switchSetup({ agent_profile: 'shop', operating_mode: 'active' }).service.agentProfileState('t1'))?.agencyConfig).toBe('missing');
    expect(await switchSetup(null).service.agentProfileState('t1')).toBeNull();
  });

  it("refuses a profile this build can't run, and a tenant that doesn't exist", async () => {
    const unknown = switchSetup({ agent_profile: 'shop', operating_mode: 'active' });
    expect(await unknown.service.setAgentProfile('t1', 'florist', 'admin@dm')).toEqual({ ok: false, reason: 'unknown_profile' });
    expect(unknown.statements).toHaveLength(0);
    expect(await switchSetup(null).service.setAgentProfile('t1', 'agency', 'admin@dm')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('pauses an active store in the same UPDATE when it is not ready for the agency', async () => {
    const { service, statements, readiness } = switchSetup({ agent_profile: 'shop', operating_mode: 'active' });
    const change = await service.setAgentProfile('t1', 'agency', 'admin@dm');
    expect(change).toMatchObject({ ok: true, changed: true, paused: true, state: { agentProfile: 'agency', operatingMode: 'paused' } });
    expect(readiness.check).toHaveBeenCalledWith('t1', 'agency');
    const updates = statements.filter((s) => s.sql.includes('UPDATE store_configs'));
    expect(updates).toHaveLength(1);
    expect(updates[0].params).toEqual(['t1', 'agency', false]);
    expect(updates[0].sql).toContain("THEN 'paused'");
  });

  it("pauses a store in hybrid mode switched to a profile that can't hold replies", async () => {
    const { service, statements } = switchSetup({ agent_profile: 'agency', operating_mode: 'hybrid' }, { ready: true, missing: [] });
    const change = await service.setAgentProfile('t1', 'shop', 'admin@dm');
    expect(change).toMatchObject({ ok: true, changed: true, paused: true });
    const update = statements.find((s) => s.sql.includes('UPDATE store_configs'))!;
    expect(update.params).toEqual(['t1', 'shop', false]);
    expect(update.sql).toContain("prev.operating_mode IN ('active', 'hybrid') THEN 'paused'");
  });

  it('keeps an active store active when it is ready for the agency', async () => {
    const { service, statements } = switchSetup({ agent_profile: 'shop', operating_mode: 'active' }, { ready: true, missing: [] });
    expect(await service.setAgentProfile('t1', 'agency', 'admin@dm')).toMatchObject({
      changed: true,
      paused: false,
      state: { agentProfile: 'agency', operatingMode: 'active' },
    });
    expect(statements.find((s) => s.sql.includes('UPDATE store_configs'))!.params).toEqual(['t1', 'agency', true]);
  });

  it('keeps a learning store learning, and keeps the agency config on the way back to the shop', async () => {
    const learning = switchSetup({ agent_profile: 'shop', operating_mode: 'learning' });
    expect(await learning.service.setAgentProfile('t1', 'agency', 'admin@dm')).toMatchObject({ changed: true, paused: false, state: { operatingMode: 'learning' } });
    // Only an active store is checked: the mode of any other doesn't change.
    expect(learning.readiness.check).not.toHaveBeenCalled();

    const back = switchSetup({ agent_profile: 'agency', operating_mode: 'paused', agency: DEMO_AGENCY_CONFIG });
    const change = await back.service.setAgentProfile('t1', 'shop', 'admin@dm');
    expect(change).toMatchObject({ changed: true, paused: false, state: { agentProfile: 'shop', agencyConfig: 'valid' } });
    const update = back.statements.find((s) => s.sql.includes('UPDATE store_configs'))!;
    expect(update.params).toEqual(['t1', 'shop', true]);
    expect(update.sql).not.toContain('flow_config');
  });

  it('keeps an active agency store active on the way back to the shop, as before, without a readiness check', async () => {
    const { service, statements, readiness } = switchSetup({ agent_profile: 'agency', operating_mode: 'active' });
    expect(await service.setAgentProfile('t1', 'shop', 'admin@dm')).toMatchObject({ changed: true, paused: false });
    expect(readiness.check).not.toHaveBeenCalled();
    expect(statements.find((s) => s.sql.includes('UPDATE store_configs'))!.params).toEqual(['t1', 'shop', true]);
  });

  it('changes nothing when the store already has that profile', async () => {
    const { service, statements } = switchSetup({ agent_profile: 'agency', operating_mode: 'learning' });
    expect(await service.setAgentProfile('t1', 'agency', 'admin@dm')).toMatchObject({ ok: true, changed: false, paused: false });
    expect(statements.some((s) => s.sql.includes('UPDATE'))).toBe(false);
  });

  it('creates the config row first for a store that has none', async () => {
    const { service, configRepo } = switchSetup({ agent_profile: 'shop', operating_mode: 'active' });
    configRepo.findOne.mockResolvedValueOnce(null as never);
    await service.setAgentProfile('t1', 'agency', 'admin@dm');
    expect(configRepo.save).toHaveBeenCalledWith({ tenantId: 't1' });
  });
});

/**
 * «/stop» and «/resume» against a fake store row: the UPDATEs move it as the SQL would. `chats`: the stores the
 * Telegram chat is connected to.
 */
function stopSetup(
  row: Partial<StoreConfig> & { operatingMode: StoreConfig['operatingMode'] },
  opts: {
    ready?: { ready: boolean; missing: string[] };
    rearmed?: number;
    stores?: string[];
    workerEnabled?: boolean;
    reminders?: string[];
    permissions?: { read: boolean; reply: boolean };
  } = {},
) {
  const store = {
    tenantId: 't1',
    agentProfile: 'agency',
    stoppedFromMode: null,
    stoppedAt: null,
    stopRemindedAt: null,
    learningStartedAt: null,
    learningNotifiedAt: null,
    ...row,
  } as StoreConfig;
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    statements.push({ sql: s, params });
    if (s.includes("SET operating_mode = 'paused', stopped_from_mode = prev.operating_mode")) {
      if (store.operatingMode === 'paused') return [[], 0];
      const was = store.operatingMode;
      store.stoppedFromMode = was as StoreConfig['stoppedFromMode'];
      store.operatingMode = 'paused';
      store.stoppedAt = new Date('2026-12-10T12:00:00Z');
      return [[{ was }], 1];
    }
    if (s.startsWith('SELECT direct_read_allowed_at')) return [opts.permissions ?? { read: true, reply: true }];
    if (s.startsWith('UPDATE conversations c SET reply_due_at')) {
      const n = opts.rearmed ?? 0;
      return [Array.from({ length: n }, (_, i) => ({ id: `c${i}` })), n];
    }
    if (s.startsWith('SELECT id, name FROM tenants')) return (params[0] as string[]).map((id) => ({ id, name: `Store ${id}` }));
    if (s.startsWith('UPDATE store_configs SET stop_reminded_at')) {
      const rows = (opts.reminders ?? []).map((tenant_id) => ({ tenant_id }));
      return [rows, rows.length];
    }
    return [];
  });
  const configRepo = { manager: { query }, findOne: jest.fn(async () => store), save: jest.fn(async (r) => r) };
  const readiness = { check: jest.fn(async () => opts.ready ?? { ready: true, missing: [] }) };
  const commands = new Map<string, (c: { chatId: string }) => Promise<string | null>>();
  const telegram = {
    onCommand: jest.fn((name: string, handler: (c: { chatId: string }) => Promise<string | null>, _description?: string) => {
      commands.set(name, handler);
    }),
    tenantsOfChat: jest.fn(async (_chatId: string) => (opts.stores ?? ['t1']).map((tenantId) => ({ tenantId, agentProfile: 'agency' }))),
    postToTenant: jest.fn(async (_tenantId: string, _text: string) => []),
  };
  const values: Record<string, unknown> = { 'admin.baseUrl': 'https://platform.directmate.app/', 'teamQuestions.workerEnabled': opts.workerEnabled ?? true };
  const replyDrafts = { cancelForStore: jest.fn(async (_tenantId: string, _reason: string) => 0) };
  const service = new StoreConfigService(
    configRepo as never,
    readiness as never,
    telegram as never,
    {} as never,
    {} as never,
    { get: (key: string) => values[key] } as never,
    replyDrafts as never,
  );
  service.onModuleInit();
  const run = (name: string, chatId = '111') => commands.get(name)!({ chatId });
  return { service, store, statements, configRepo, readiness, telegram, run, replyDrafts };
}

describe('StoreConfigService: «/stop» and «/resume» (stage 6)', () => {
  it('registers both commands with their lines for the bot menu', () => {
    const { telegram } = stopSetup({ operatingMode: 'active' });
    expect(telegram.onCommand).toHaveBeenCalledWith('stop', expect.any(Function), 'Поставити AI-агента на паузу');
    expect(telegram.onCommand).toHaveBeenCalledWith('resume', expect.any(Function), 'Увімкнути AI-агента після паузи');
  });

  it('pauses the store in one UPDATE that remembers its mode, and drops the replies held for approval', async () => {
    const t = stopSetup({ operatingMode: 'hybrid' });
    expect(await t.service.stop('t1')).toEqual({ stopped: true, was: 'hybrid' });
    expect(t.store).toMatchObject({ operatingMode: 'paused', stoppedFromMode: 'hybrid' });
    expect(t.statements[0].sql).toContain("WHERE sc.tenant_id = $1 AND prev.operating_mode <> 'paused'");
    expect(t.statements[0].sql).toContain('stopped_at = now()');
    expect(t.replyDrafts.cancelForStore).toHaveBeenCalledWith('t1', 'paused');
  });

  it('says a paused store is paused already, and whether it knows the mode to return to', async () => {
    const remembered = stopSetup({ operatingMode: 'paused', stoppedFromMode: 'learning' });
    expect(await remembered.service.stop('t1')).toEqual({ stopped: false, resumable: true });
    const never = stopSetup({ operatingMode: 'paused' });
    expect(await never.service.stop('t1')).toEqual({ stopped: false, resumable: false });
    expect(never.replyDrafts.cancelForStore).not.toHaveBeenCalled();
  });

  it('resumes to the mode it had, through the readiness and permission checks, and picks up who wrote meanwhile', async () => {
    const t = stopSetup({ operatingMode: 'paused', stoppedFromMode: 'active', stoppedAt: new Date('2026-12-10T12:00:00Z') }, { rearmed: 2 });
    expect(await t.service.resume('t1')).toEqual({ ok: true, mode: 'active', rearmed: 2 });
    expect(t.readiness.check).toHaveBeenCalledWith('t1', 'agency');
    expect(t.store).toMatchObject({ operatingMode: 'active', stoppedFromMode: null, stoppedAt: null, stopRemindedAt: null });
    expect(t.configRepo.save).toHaveBeenCalledWith(t.store);
    const rearm = t.statements.find((s) => s.sql.startsWith('UPDATE conversations c SET reply_due_at'))!;
    expect(rearm.params).toEqual(['t1', new Date('2026-12-10T12:00:00Z')]);
    expect(rearm.sql).toContain("c.channel = 'instagram' AND c.status = 'active' AND c.reply_due_at IS NULL");
    expect(rearm.sql).toContain("= 'user'");
    expect(rearm.sql).toContain("interval '24 hours'");
    // And where the team answered the agent's question during the pause: that answer is still to be passed on.
    expect(rearm.sql).toContain("q.status = 'answered' AND q.relayed_at IS NULL");
  });

  it("returns a shop to the mode it had without the first-go-live check: «/stop» can always be undone from the chat", async () => {
    // A shop a superadmin switched on without notes: today's gate would refuse it.
    const shop = stopSetup({ operatingMode: 'paused', stoppedFromMode: 'active', agentProfile: 'shop' }, { ready: { ready: false, missing: ['knowledge'] } });
    expect(await shop.service.resume('t1')).toEqual({ ok: true, mode: 'active', rearmed: 0 });
    expect(shop.readiness.check).not.toHaveBeenCalled();
    expect(shop.store.operatingMode).toBe('active');
    // The owner's permission is still theirs to give.
    const noPermission = stopSetup({ operatingMode: 'paused', stoppedFromMode: 'active', agentProfile: 'shop' }, { permissions: { read: true, reply: false } });
    expect(await noPermission.service.resume('t1')).toEqual({ ok: false, reason: 'not_ready', missing: ['reply_permission'] });
  });

  it('picks nothing up after a pause set in the admin (no stop time)', async () => {
    const t = stopSetup({ operatingMode: 'paused', stoppedFromMode: 'learning' });
    expect(await t.service.resume('t1')).toEqual({ ok: true, mode: 'learning', rearmed: 0 });
    expect(t.statements.some((s) => s.sql.startsWith('UPDATE conversations'))).toBe(false);
  });

  it("stays paused when the store is no longer ready, isn't paused, or has no mode to return to", async () => {
    const notReady = stopSetup({ operatingMode: 'paused', stoppedFromMode: 'active' }, { ready: { ready: false, missing: ['telegram'] } });
    expect(await notReady.service.resume('t1')).toEqual({ ok: false, reason: 'not_ready', missing: ['telegram'] });
    expect(notReady.store.operatingMode).toBe('paused');
    expect(notReady.configRepo.save).not.toHaveBeenCalled();
    expect(await stopSetup({ operatingMode: 'learning' }).service.resume('t1')).toEqual({ ok: false, reason: 'not_paused', mode: 'learning' });
    expect(await stopSetup({ operatingMode: 'paused' }).service.resume('t1')).toEqual({ ok: false, reason: 'no_mode' });
  });

  it('drops what is held for approval once a saved mode is anything but hybrid, and keeps it in hybrid', async () => {
    const onboarding = { markCompleted: jest.fn(async () => undefined) };
    const replyDrafts = { cancelForStore: jest.fn(async (_tenantId: string, _reason: string) => 0) };
    const service = new StoreConfigService({} as never, {} as never, {} as never, onboarding as never, {} as never, {} as never, replyDrafts as never);
    await service.afterModeSaved('t1', 'hybrid', false);
    expect(replyDrafts.cancelForStore).not.toHaveBeenCalled();
    await service.afterModeSaved('t1', 'active', false);
    expect(replyDrafts.cancelForStore).toHaveBeenLastCalledWith('t1', 'mode');
    await service.afterModeSaved('t1', 'paused', false);
    expect(replyDrafts.cancelForStore).toHaveBeenLastCalledWith('t1', 'paused');
    // Setup is over in every mode that runs the agent, hybrid too.
    expect(onboarding.markCompleted).toHaveBeenCalledTimes(2);
  });

  it('remembers the mode a pause in the admin interrupts, and forgets it on any other change', async () => {
    const { service, store } = stopSetup({ operatingMode: 'active' });
    expect(await service.applyMode(store, 'paused')).toEqual({ ok: true, wentLive: false });
    expect(store).toMatchObject({ operatingMode: 'paused', stoppedFromMode: 'active', stoppedAt: null });
    await service.applyMode(store, 'paused');
    expect(store.stoppedFromMode).toBe('active');
    await service.applyMode(store, 'learning');
    expect(store).toMatchObject({ operatingMode: 'learning', stoppedFromMode: null });
  });

  it('answers the commands in a connected chat, in the team\'s words, and stays quiet in any other chat', async () => {
    const t = stopSetup({ operatingMode: 'active' }, { rearmed: 3 });
    expect(await t.run('stop')).toBe('⏸ AI-агент на паузі: нічого не надсилає клієнтам, поки ви його не ввімкнете.\nУвімкнути: /resume');
    expect(await t.run('stop')).toBe('⏸ AI-агент уже на паузі.\nУвімкнути: /resume');
    t.store.stoppedAt = new Date('2026-12-10T12:00:00Z');
    expect(await t.run('resume')).toBe(
      '▶️ AI-агент знову працює (активний режим).\nКлієнтів, які писали під час паузи: 3. AI-агент зараз візьметься за них.',
    );
    expect(await t.run('resume')).toBe('▶️ AI-агент не на паузі: він працює (активний режим).');
    const stranger = stopSetup({ operatingMode: 'active' }, { stores: [] });
    expect(await stranger.run('stop')).toBeNull();
    expect(await stranger.run('resume')).toBeNull();
    expect(stranger.store.operatingMode).toBe('active');
  });

  it('says why a store could not be switched back on, and where a pause without a mode is lifted', async () => {
    const notReady = stopSetup({ operatingMode: 'paused', stoppedFromMode: 'active' }, { ready: { ready: false, missing: ['telegram', 'agency_config'] } });
    expect(await notReady.run('resume')).toBe(
      '⚠️ Не вдалося ввімкнути AI-агента: Telegram не підключено; налаштування агенції не заповнені.\nВін лишається на паузі. Налаштування: https://platform.directmate.app/settings',
    );
    const noMode = stopSetup({ operatingMode: 'paused' });
    expect(await noMode.run('resume')).toBe('⏸ AI-агент уже на паузі. Увімкнути його можна в налаштуваннях: https://platform.directmate.app/settings');
  });

  it('names each store in a chat connected to several', async () => {
    const t = stopSetup({ operatingMode: 'active' }, { stores: ['t1', 't2'] });
    const answer = await t.run('stop');
    expect(answer).toContain('Store t1\n⏸ AI-агент на паузі');
    expect(answer).toContain('\n\nStore t2\n⏸ AI-агент уже на паузі');
  });

  it('reminds the team once that the store is still paused, and never from the CLI scripts', async () => {
    const t = stopSetup({ operatingMode: 'paused' }, { reminders: ['t1'] });
    await t.service.remindStopped();
    const claim = t.statements.find((s) => s.sql.startsWith('UPDATE store_configs SET stop_reminded_at'))!;
    expect(claim.sql).toContain("operating_mode = 'paused' AND stopped_at IS NOT NULL AND stop_reminded_at IS NULL");
    expect(claim.params).toEqual([2]);
    expect(t.telegram.postToTenant).toHaveBeenCalledWith('t1', '⏸ AI-агент на паузі вже 2 години й нікому не відповідає.\nУвімкнути: /resume');
    const cli = stopSetup({ operatingMode: 'paused' }, { reminders: ['t1'], workerEnabled: false });
    await cli.service.remindStopped();
    expect(cli.telegram.postToTenant).not.toHaveBeenCalled();
  });
});
