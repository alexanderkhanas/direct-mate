import { StoreConfigService } from './store-config.service';
import type { StoreConfig } from './entities/store-config.entity';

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
