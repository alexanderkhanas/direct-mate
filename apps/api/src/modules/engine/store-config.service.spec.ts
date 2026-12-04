import { StoreConfigService } from './store-config.service';
import type { StoreConfig } from './entities/store-config.entity';
import { DEMO_AGENCY_CONFIG } from '../../scripts/seed/knowledge/demo-agency';

/** The mode rules with the permissions granted and the store ready, so only the profile decides. */
function setup() {
  const configRepo = { manager: { query: jest.fn(async () => [{ read: true, reply: true }]) } };
  const readiness = { check: jest.fn(async () => ({ ready: true, missing: [] })) };
  const service = new StoreConfigService(configRepo as never, readiness as never, {} as never, {} as never, {} as never);
  const config = (agentProfile: string | undefined, operatingMode: StoreConfig['operatingMode'] = 'paused') =>
    ({ tenantId: 't1', agentProfile, operatingMode, learningStartedAt: null, learningNotifiedAt: null }) as StoreConfig;
  return { service, config, readiness };
}

describe('StoreConfigService.applyMode and the agent profile', () => {
  it("won't turn on a store whose agent can't answer real contacts yet, not even for a superadmin", async () => {
    const { service, config } = setup();
    const agency = config('agency');
    expect(await service.applyMode(agency, 'active')).toEqual({ ok: false, missing: ['profile_not_live'] });
    expect(await service.applyMode(agency, 'active', { skipGate: true })).toEqual({ ok: false, missing: ['profile_not_live'] });
    expect(agency.operatingMode).toBe('paused');
  });

  it('lets that store learn (drafts only) or pause', async () => {
    const { service, config } = setup();
    expect(await service.applyMode(config('agency'), 'learning')).toEqual({ ok: true, wentLive: false });
    expect(await service.applyMode(config('agency', 'learning'), 'paused')).toEqual({ ok: true, wentLive: false });
  });

  it('turns on a shop as before, and a store with no profile yet counts as a shop', async () => {
    const { service, config } = setup();
    expect(await service.applyMode(config('shop'), 'active')).toEqual({ ok: true, wentLive: true });
    expect(await service.applyMode(config(undefined), 'active')).toEqual({ ok: true, wentLive: true });
  });

  it("refuses a profile this build doesn't know", async () => {
    const { service, config } = setup();
    expect(await service.applyMode(config('florist'), 'active')).toEqual({ ok: false, missing: ['profile_not_live'] });
  });
});

/**
 * The superadmin's profile switch, against a fake store: `row` is what the state query reads, and the UPDATE moves
 * the profile (and pauses an active store when the new agent can't go live), as the SQL would.
 */
function switchSetup(row: { agent_profile: string; operating_mode: string; agency?: unknown } | null) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const store = row && { conversations: 3, leads: 2, products: 0, agency: null, ...row };
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (sql.includes('FROM tenants t')) return store ? [{ ...store }] : [];
    if (sql.includes('UPDATE store_configs')) {
      const was = store!.operating_mode;
      store!.agent_profile = params[1] as string;
      if (!params[2] && was === 'active') store!.operating_mode = 'paused';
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
  const service = new StoreConfigService(configRepo as never, {} as never, {} as never, {} as never, {} as never);
  return { service, statements, configRepo };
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

  it('pauses an active store in the same UPDATE when its new agent cannot answer live contacts', async () => {
    const { service, statements } = switchSetup({ agent_profile: 'shop', operating_mode: 'active' });
    const change = await service.setAgentProfile('t1', 'agency', 'admin@dm');
    expect(change).toMatchObject({ ok: true, changed: true, paused: true, state: { agentProfile: 'agency', operatingMode: 'paused' } });
    const updates = statements.filter((s) => s.sql.includes('UPDATE store_configs'));
    expect(updates).toHaveLength(1);
    expect(updates[0].params).toEqual(['t1', 'agency', false]);
    expect(updates[0].sql).toContain("THEN 'paused'");
  });

  it('keeps a learning store learning, and keeps the agency config on the way back to the shop', async () => {
    const learning = switchSetup({ agent_profile: 'shop', operating_mode: 'learning' });
    expect(await learning.service.setAgentProfile('t1', 'agency', 'admin@dm')).toMatchObject({ changed: true, paused: false, state: { operatingMode: 'learning' } });

    const back = switchSetup({ agent_profile: 'agency', operating_mode: 'paused', agency: DEMO_AGENCY_CONFIG });
    const change = await back.service.setAgentProfile('t1', 'shop', 'admin@dm');
    expect(change).toMatchObject({ changed: true, paused: false, state: { agentProfile: 'shop', agencyConfig: 'valid' } });
    const update = back.statements.find((s) => s.sql.includes('UPDATE store_configs'))!;
    expect(update.params).toEqual(['t1', 'shop', true]);
    expect(update.sql).not.toContain('flow_config');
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
