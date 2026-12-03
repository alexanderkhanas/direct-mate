import { AgentProfileRegistry } from './profile-registry';
import type { ShopProfile } from './shop.profile';

describe('AgentProfileRegistry', () => {
  const shop = { id: 'shop' } as unknown as ShopProfile;
  const registry = new AgentProfileRegistry(shop);

  it('runs the shop profile for a shop', () => {
    expect(registry.get('shop')).toBe(shop);
  });

  it("has no default: a profile this build doesn't have gets nothing, never the shop's", () => {
    expect(registry.get('agency')).toBeNull();
    expect(registry.get('')).toBeNull();
    expect(registry.get('Shop')).toBeNull();
  });
});
