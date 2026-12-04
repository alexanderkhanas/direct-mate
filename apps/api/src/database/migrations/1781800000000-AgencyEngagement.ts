import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Engagement: whom the agency agent answers at all (docs/agency-agent, stage 3a).
 *
 * - `customers.agent_standing`: the team's or the owner's word about a contact. `mute`: the agent never answers
 *   them; `engage`: it answers them without the screen. Null: the rules decide.
 * - `customers.agent_standing_reason`: who said so, as a code only (the never-answer list, a team tap), never free
 *   text. With `agent_standing_at` it holds no personal data, so the personal-data scrub leaves these columns alone
 *   and a muted contact stays muted after it.
 * - `customers.engage_asked_at`: when the team was last asked «Відповідати цьому контакту?» about this contact.
 * - `conversation_traces.engagement_rule`: which rule decided the turn, answered turns too. Technical, kept by the
 *   scrub like `silent_reason`.
 */
export class AgencyEngagement1781800000000 implements MigrationInterface {
  name = 'AgencyEngagement1781800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE customers
        ADD COLUMN agent_standing text NULL
          CONSTRAINT customers_agent_standing_check CHECK (agent_standing IN ('mute', 'engage')),
        ADD COLUMN agent_standing_reason text NULL
          CONSTRAINT customers_agent_standing_reason_check
          CHECK (agent_standing_reason IN ('never_answer_list', 'team_not_lead', 'team_yes', 'team_no')),
        ADD COLUMN agent_standing_at timestamptz NULL,
        ADD COLUMN engage_asked_at timestamptz NULL
    `);
    await queryRunner.query(`
      CREATE INDEX customers_agent_standing_by_tenant ON customers (tenant_id, agent_standing_at DESC)
        WHERE agent_standing IS NOT NULL
    `);
    await queryRunner.query(`ALTER TABLE conversation_traces ADD COLUMN engagement_rule text NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE conversation_traces DROP COLUMN engagement_rule`);
    await queryRunner.query(`DROP INDEX customers_agent_standing_by_tenant`);
    await queryRunner.query(`
      ALTER TABLE customers
        DROP COLUMN engage_asked_at,
        DROP COLUMN agent_standing_at,
        DROP COLUMN agent_standing_reason,
        DROP COLUMN agent_standing
    `);
  }
}
