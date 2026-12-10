// Takes customers' personal data out of conversations quiet for the store's
// number of days, for the stores that switched it on
// (tenant_settings.personal_data_scrub_days; modules/privacy). The API does
// this every night at 03:30; this runs it now, or counts what it would change.
//
//   npm run pd:scrub -- [--tenant <slug>] [--dry] [--limit 500]
//   npm run pd:scrub:prod -- --tenant taptap --dry        (on the server, compiled)
//
// Prints counts only, never content.

import 'reflect-metadata';
import { AppDataSource } from '../database/data-source';
import { PersonalDataScrubber, SCRUB_BATCH } from '../modules/privacy/personal-data-scrubber';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const tenantSlug = arg('tenant');
  const dryRun = process.argv.includes('--dry');
  const limit = Number(arg('limit') ?? SCRUB_BATCH);
  if (!Number.isInteger(limit) || limit <= 0) {
    console.error('Usage: pd:scrub [--tenant <slug>] [--dry] [--limit <conversations per store>]');
    process.exit(1);
  }
  // Query logging (on outside production) would print the messages it rewrites. TypeORM rebuilds its
  // logger only when `logger` or a truthy `logging` is passed, hence both.
  AppDataSource.setOptions({ logger: 'simple-console', logging: false });
  await AppDataSource.initialize();
  try {
    const results = await new PersonalDataScrubber(AppDataSource, console).run({ tenantSlug, dryRun, limit });
    if (results.length === 0) {
      console.log(tenantSlug ? `${tenantSlug} doesn't have the scrub switched on (or doesn't exist)` : 'No store has the scrub switched on');
      return;
    }
    for (const r of results) {
      console.log(
        `${dryRun ? 'Would scrub' : 'Scrubbed'} ${r.slug} (quiet ${r.days}+ days): ${r.conversations} conversations, ` +
          `${r.messages} messages, ${r.files} files, ${r.checkouts} checkouts, ${r.traces} traces, ${r.briefs} lead briefs, ` +
          `${r.teamQuestions} team questions, ${r.teamNotices} team notices, ${r.replyDrafts} reply drafts, ${r.teamFacts} lead facts, ${r.customers} customers, ` +
          `${r.backgrounds} background usernames, ${r.learningPairs} learning pairs`,
      );
      if (r.conversations === limit) console.log(`  ${limit} is the batch limit: run again for the rest`);
    }
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err) => {
  console.error(`✗ ${(err as Error).message}`);
  process.exit(1);
});
