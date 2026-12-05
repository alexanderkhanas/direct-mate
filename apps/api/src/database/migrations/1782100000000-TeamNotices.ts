import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The agency agent tells its team what a current client sent (docs/agency-agent, stage 3e).
 *
 * - `team_notices`: one row per message the agent passed to the store's team in Telegram (`tell_team`): edits, an
 *   approval to publish, materials, anything the team must act on with no answer expected. Not numbered: the team
 *   doesn't `/answer` it, they reply to the client in Direct. `mode`: `live` went to Telegram, `demo` (the test chat,
 *   the simulator) was only recorded. `text` (the agent's note) and `contact_words` (what the client wrote) are
 *   cleared by the personal-data scrub with the conversation. The indexes serve the daily limits (per conversation,
 *   and live per store).
 */
export class TeamNotices1782100000000 implements MigrationInterface {
  name = 'TeamNotices1782100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE team_notices (
        id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        mode text NOT NULL CONSTRAINT team_notices_mode_check CHECK (mode IN ('live', 'demo')),
        text text,
        contact_words text,
        telegram_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX team_notices_by_conversation ON team_notices (conversation_id, created_at DESC)`);
    await queryRunner.query(`CREATE INDEX team_notices_live ON team_notices (tenant_id, created_at DESC) WHERE mode = 'live'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE team_notices`);
  }
}
