import { AgentStoreSettingsService } from './store-settings.service';

const TENANT = { id: 't1', slug: 'demo-store', name: 'Demo Store', timezone: 'Europe/Kyiv' };

/** The service over one tenant, with `config` as its `store_configs` row (null: the store has none). */
const service = (config: Record<string, unknown> | null) =>
  new AgentStoreSettingsService(
    { findOne: async () => config } as never,
    { findOne: async () => null } as never,
    { findOne: async () => TENANT } as never,
    { find: async () => [] } as never,
  );

describe('AgentStoreSettingsService: the agent profile', () => {
  it('reads it from the store config row', async () => {
    expect((await service({ agentProfile: 'shop' }).load('t1')).profile).toBe('shop');
  });

  it("keeps a profile this build doesn't know as stored, for the registry to refuse, instead of making it a shop", async () => {
    expect((await service({ agentProfile: 'florist' }).load('t1')).profile).toBe('florist');
  });

  it("makes a store with no config row a shop, as the column's default does", async () => {
    expect((await service(null).load('t1')).profile).toBe('shop');
  });
});
