/**
 * Imported first by CLI scripts that boot the whole AppModule (the
 * simulator): background workers that spend shared budgets stay off, so a
 * script run never reads a store's Instagram history or claims its import,
 * never fetches a store's Instagram content, and never reminds a team about
 * its open questions or its waiting drafts, never sends a team a lead card it still owes, never reminds a quiet lead, or
 * touches the bot's command menu. Must run
 * before the app's configuration is read.
 */
process.env.HISTORY_IMPORT_WORKER_ENABLED = 'false';
process.env.CONTENT_FETCH_WORKER_ENABLED = 'false';
process.env.INSTAGRAM_TOKEN_REFRESH_WORKER_ENABLED = 'false';
process.env.PERSONAL_DATA_SCRUB_WORKER_ENABLED = 'false';
process.env.TEAM_QUESTIONS_WORKER_ENABLED = 'false';
process.env.REPLY_DRAFTS_WORKER_ENABLED = 'false';
process.env.FOLLOW_UPS_WORKER_ENABLED = 'false';
process.env.TEAM_DELIVERY_WORKER_ENABLED = 'false';
process.env.BILLING_WORKER_ENABLED = 'false';

export {};
