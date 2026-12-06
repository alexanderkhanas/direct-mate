// Agency demo builder: the demo-agency tenant, an invented SMM and video agency (agent profile 'agency').
// Tenant, settings and a store config whose flow_config.agency is the services sheet, questions, replies,
// campaign and links (seed/knowledge/demo-agency.ts). No catalog: an agency sells services.
//
// Its operating mode is learning: an agency store can't be active until its agent knows whom not to answer
// (stage 3a), and learning (unlike paused) lets the simulator and the test chat run it in demo mode.

import { DataSource } from 'typeorm';
import { parseAgencyConfig } from '../../../modules/agent/profiles/agency/agency-config';
import {
  DEMO_AGENCY_BACKGROUNDS,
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

  const backgrounds = await seedContactBackgrounds(ds, tenantId);
  console.log(`  contact_backgrounds: ${backgrounds} (invented, stage 5a)`);

  console.log(`✓ Agency tenant ready: ${opts.slug}\n`);
  return tenantId;
}

/**
 * The demo agency's Direct before its agent joined (stage 5a): invented backgrounds, as the setup's read keeps them.
 * Idempotent (upsert by contact), so it also fills a store seeded before stage 5a.
 */
export async function seedContactBackgrounds(ds: DataSource, tenantId: string): Promise<number> {
  for (const b of DEMO_AGENCY_BACKGROUNDS) {
    await ds.query(
      `INSERT INTO contact_backgrounds
         (tenant_id, channel, external_user_id, username, kind, stage, waiting_on, last_from, summary, agreed, open_items,
          last_message_at, thread_updated_at, messages_read, source, model, read_at)
       VALUES ($1, 'instagram', $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb,
               now() - make_interval(days => $11), now() - make_interval(days => $11), 0, 'batch', 'seed', now())
       ON CONFLICT (tenant_id, channel, external_user_id) DO UPDATE SET
         username = EXCLUDED.username, kind = EXCLUDED.kind, stage = EXCLUDED.stage, waiting_on = EXCLUDED.waiting_on,
         last_from = EXCLUDED.last_from, summary = EXCLUDED.summary, agreed = EXCLUDED.agreed, open_items = EXCLUDED.open_items,
         last_message_at = EXCLUDED.last_message_at, thread_updated_at = EXCLUDED.thread_updated_at, hidden_at = NULL,
         read_at = now(), updated_at = now()`,
      [
        tenantId,
        b.externalUserId,
        b.username,
        b.kind,
        b.stage,
        b.waitingOn,
        b.lastFrom,
        b.summary,
        JSON.stringify(b.agreed),
        JSON.stringify(b.open),
        b.daysAgo,
      ],
    );
  }
  return DEMO_AGENCY_BACKGROUNDS.length;
}
