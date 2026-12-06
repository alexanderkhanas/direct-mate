import type { DataSource } from 'typeorm';
import { GRAPH_BUDGET_KEY } from '../../../common/meta-graph';

/**
 * Meta's message-read budget is the app's, shared by every store (docs/v2-agent/ig-conversation-history.md): one
 * `app_state` row holds the last `x-app-usage` reading and any pause. The history import and the agency's read on
 * first contact (stage 5a) both read and write it.
 */

/** Stop reading once a call reports this share (%) of the app's hourly budget used. */
export const USAGE_CEILING = 75;

type Queryable = Pick<DataSource, 'query'>;

/** When the pause on message reads ends, or null when there is none. */
export async function graphPausedUntil(db: Queryable): Promise<string | null> {
  const [row]: Array<{ paused_until: string }> = await db.query(
    `SELECT value->>'pausedUntil' AS paused_until FROM app_state
      WHERE key = $1 AND (value->>'pausedUntil')::timestamptz > now()`,
    [GRAPH_BUDGET_KEY],
  );
  return row?.paused_until ?? null;
}

/** The latest `x-app-usage` reading; at the ceiling, every store's reads pause until the reading is an hour old. */
export async function recordGraphUsage(db: Queryable, usage: number): Promise<void> {
  await db.query(
    `INSERT INTO app_state (key, value)
     VALUES ($1, jsonb_build_object('usage', $2::numeric, 'usageAt', now(),
               'pausedUntil', CASE WHEN $2::numeric >= $3 THEN now() + interval '1 hour' END))
     ON CONFLICT (key) DO UPDATE SET
       value = app_state.value || jsonb_build_object('usage', $2::numeric, 'usageAt', now())
               || CASE WHEN $2::numeric >= $3 THEN jsonb_build_object('pausedUntil', now() + interval '1 hour') ELSE '{}'::jsonb END,
       updated_at = now()`,
    [GRAPH_BUDGET_KEY, usage, USAGE_CEILING],
  );
}

/** Meta refused (code 4 or another throttle): nobody reads for an hour. */
export async function pauseGraphReads(db: Queryable): Promise<void> {
  await db.query(
    `INSERT INTO app_state (key, value) VALUES ($1, jsonb_build_object('pausedUntil', now() + interval '1 hour'))
     ON CONFLICT (key) DO UPDATE SET
       value = app_state.value || jsonb_build_object('pausedUntil', now() + interval '1 hour'), updated_at = now()`,
    [GRAPH_BUDGET_KEY],
  );
}
