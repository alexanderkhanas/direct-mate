import { Injectable } from '@nestjs/common';
import type { AgentProfile } from './agent-profile';
import { AgencyProfile } from './agency/agency.profile';
import { ShopProfile } from './shop.profile';

/**
 * The agent profiles this build can run, by `store_configs.agent_profile`. There is no default: a store whose profile
 * isn't here gets no agent (`AgentService.runTurn` hands off with `agent_error`; the turn runner skips it in live
 * mode), never another profile's.
 */
@Injectable()
export class AgentProfileRegistry {
  private readonly byId: ReadonlyMap<string, AgentProfile>;

  constructor(shop: ShopProfile, agency: AgencyProfile) {
    this.byId = new Map<string, AgentProfile>([
      [shop.id, shop],
      [agency.id, agency],
    ]);
  }

  get(id: string): AgentProfile | null {
    return this.byId.get(id) ?? null;
  }
}
