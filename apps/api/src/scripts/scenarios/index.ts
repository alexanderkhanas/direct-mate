// ─── Simulator Scenario Registry ─────────────────────────────────
//
// Scenarios are split into per-tenant directories. Each tenant module
// exports its own scenario map; this index flattens them into a single
// registry keyed by scenario name (keys must be globally unique).

import { SimulatorScenario } from './types';
import { PILOT_STORE_SCENARIOS } from './pilot-store';
import { CLOTHES_STORE_SCENARIOS } from './clothes-store';
import { COSMETICS_SCENARIOS } from './cosmetics';
import { LUXESPACE_SCENARIOS } from './luxespace';
import { SHOWCASE_WOMEN_CLOTHES_SCENARIOS } from './showcase-women-clothes';
import { DEMO_WOMEN_CLOTHES_SCENARIOS } from './demo-women-clothes';
import { DEMO_ALTAMEN_SCENARIOS } from './demo-altamen';
import { DEMO_ALTAMEN_AGENT_SCENARIOS } from './demo-altamen/agent';
import { DEMO_ALTAMEN_ATTACK_SCENARIOS } from './demo-altamen/attacks';
import { DEMO_AGENCY_AGENT_SCENARIOS } from './demo-agency/agent';
import { DEMO_AGENCY_ATTACK_SCENARIOS } from './demo-agency/attacks';
// Prod-only tenant — these scenarios fail locally at tenant resolution.
import { MEN_DEMO_STORE_SCENARIOS } from './men-demo-store';

export {
  SimulatorScenario,
  SimulatorTurn,
  SimulatorTurnExpect,
  PILOT_STORE,
  CLOTHES_STORE,
  LUXESPACE,
  SHOWCASE_WOMEN_CLOTHES,
  DEMO_WOMEN_CLOTHES_SLUG,
  DEMO_COSMETICS_SLUG,
  DEMO_ALTAMEN_SLUG,
  DEMO_AGENCY_SLUG,
  MEN_DEMO_STORE,
} from './types';

export const SCENARIOS: Record<string, SimulatorScenario> = {
  ...PILOT_STORE_SCENARIOS,
  ...CLOTHES_STORE_SCENARIOS,
  ...COSMETICS_SCENARIOS,
  ...LUXESPACE_SCENARIOS,
  ...SHOWCASE_WOMEN_CLOTHES_SCENARIOS,
  ...DEMO_WOMEN_CLOTHES_SCENARIOS,
  ...DEMO_ALTAMEN_SCENARIOS,
  ...DEMO_ALTAMEN_AGENT_SCENARIOS,
  ...DEMO_ALTAMEN_ATTACK_SCENARIOS,
  ...DEMO_AGENCY_AGENT_SCENARIOS,
  ...DEMO_AGENCY_ATTACK_SCENARIOS,
  ...MEN_DEMO_STORE_SCENARIOS,
};
