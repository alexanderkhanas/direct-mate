// Agency demo builder: the demo-agency tenant, an invented SMM and video agency (agent profile 'agency').
// Tenant, settings and a store config whose flow_config.agency is the services sheet, questions, replies,
// campaign and links (seed/knowledge/demo-agency.ts). No catalog: an agency sells services.
//
// Its operating mode is learning: an agency store can't be active until its agent knows whom not to answer
// (stage 3a), and learning (unlike paused) lets the simulator and the test chat run it in demo mode.

import { DataSource } from 'typeorm';
import { parseAgencyConfig } from '../../../modules/agent/profiles/agency/agency-config';
import {
  DEMO_AGENCY_CONFIG,
  DEMO_AGENCY_HANDOFF,
  DEMO_AGENCY_NOTES,
  DEMO_AGENCY_TENANT_SETTINGS,
  DEMO_AGENCY_WELCOME,
} from '../knowledge/demo-agency';
import { CreateTenantOpts, createStoreConfig, createTenant, createTenantSettings } from './tenant-builder';

export async function buildAgencyTenant(ds: DataSource, opts: CreateTenantOpts): Promise<string> {
  // The agent would stay silent on every turn with an invalid config: fail the seed instead.
  const parsed = parseAgencyConfig(DEMO_AGENCY_CONFIG);
  if (!parsed.ok) throw new Error(`The demo agency config is invalid:\n  ${parsed.errors.join('\n  ')}`);

  console.log(`\n→ Building agency tenant: ${opts.slug}`);
  const tenantId = await createTenant(ds, opts);
  console.log(`  tenant: ${tenantId}`);

  await createTenantSettings(ds, tenantId, DEMO_AGENCY_TENANT_SETTINGS);
  console.log(`  tenant_settings: ✓`);

  await createStoreConfig(ds, tenantId, {
    brandConfig: { welcomeLine: DEMO_AGENCY_WELCOME },
    flowConfig: { agency: DEMO_AGENCY_CONFIG },
    checkoutConfig: {},
    escalationConfig: {},
    recommendationConfig: {},
    handoffConfig: { announceText: DEMO_AGENCY_HANDOFF },
    fallbackConfig: {},
    operatingMode: 'learning',
    knowledgeDoc: DEMO_AGENCY_NOTES,
    agentProfile: 'agency',
  });
  console.log(
    `  store_config: ✓ (agent_profile=agency, ${parsed.config.services.length} services, ` +
      `${parsed.config.qualification.length} questions)`,
  );

  console.log(`✓ Agency tenant ready: ${opts.slug}\n`);
  return tenantId;
}
