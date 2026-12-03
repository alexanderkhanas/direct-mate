// Seed entry: demo-agency tenant (agent profile 'agency', invented content).
// Run via: npm run seed:demo:agency (or seed:demo:prod:agency in prod).
//
// Steps:
//   1. Hard-delete `demo-agency` (idempotency on re-run; CASCADE takes its conversations and lead briefs).
//   2. assertNoOrphans — fail loudly if it survived deletion.
//   3. Build demo-agency from code via agency-builder.
// The API loads demo tenants at boot: restart it after the first seed for the demo widget to know the slug.

import 'reflect-metadata';
import { AppDataSource } from '../database/data-source';
import { buildAgencyTenant } from './seed/builders/agency-builder';
import { DEMO_AGENCY_NAME } from './seed/knowledge/demo-agency';
import { assertNoOrphans, deleteTenantBySlug } from './seed/builders/tenant-builder';

const DEMO_SLUG = 'demo-agency';

async function seed(): Promise<void> {
  await AppDataSource.initialize();
  try {
    await deleteTenantBySlug(AppDataSource, DEMO_SLUG);
    await assertNoOrphans(AppDataSource, [DEMO_SLUG]);

    await buildAgencyTenant(AppDataSource, {
      slug: DEMO_SLUG,
      name: DEMO_AGENCY_NAME,
      businessType: 'general',
    });

    console.log('✓ demo-agency seed complete.');
  } finally {
    await AppDataSource.destroy();
  }
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});
