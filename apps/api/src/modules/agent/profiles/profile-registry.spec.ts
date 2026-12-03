import { AgentProfileRegistry } from './profile-registry';
import type { AgencyProfile } from './agency/agency.profile';
import type { ShopProfile } from './shop.profile';

describe('AgentProfileRegistry', () => {
  const shop = { id: 'shop' } as unknown as ShopProfile;
  const agency = { id: 'agency' } as unknown as AgencyProfile;
  const registry = new AgentProfileRegistry(shop, agency);

  it('runs each store with its own profile', () => {
    expect(registry.get('shop')).toBe(shop);
    expect(registry.get('agency')).toBe(agency);
  });

  it("has no default: a profile this build doesn't have gets nothing, never the shop's", () => {
    expect(registry.get('florist')).toBeNull();
    expect(registry.get('')).toBeNull();
    expect(registry.get('Shop')).toBeNull();
  });
});
