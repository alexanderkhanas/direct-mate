import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A manager in the chat (docs/agency-agent, stage 3b).
 *
 * - `customers.ownership_asked_at`: when the team was asked «Цей чат завжди вестиме менеджер?» about this contact,
 *   after a manager's first reply to them. Asked once per contact.
 * - The standing reason gains `manager_owned` (the team said a manager always handles the chat: muted) and
 *   `manager_released` (the team said the agent may answer there: engaged). Codes and dates only, so the personal-data
 *   scrub leaves them alone.
 */
export class AgencyOwnership1781900000000 implements MigrationInterface {
  name = 'AgencyOwnership1781900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE customers ADD COLUMN ownership_asked_at timestamptz NULL`);
    await queryRunner.query(`
      ALTER TABLE customers
        DROP CONSTRAINT customers_agent_standing_reason_check,
        ADD CONSTRAINT customers_agent_standing_reason_check
          CHECK (agent_standing_reason IN (
            'never_answer_list', 'team_not_lead', 'team_yes', 'team_no', 'manager_owned', 'manager_released'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The two new reasons have no older code: their standings go with them.
    await queryRunner.query(`
      UPDATE customers SET agent_standing = NULL, agent_standing_reason = NULL, agent_standing_at = NULL
       WHERE agent_standing_reason IN ('manager_owned', 'manager_released')
    `);
    await queryRunner.query(`
      ALTER TABLE customers
        DROP CONSTRAINT customers_agent_standing_reason_check,
        ADD CONSTRAINT customers_agent_standing_reason_check
          CHECK (agent_standing_reason IN ('never_answer_list', 'team_not_lead', 'team_yes', 'team_no'))
    `);
    await queryRunner.query(`ALTER TABLE customers DROP COLUMN ownership_asked_at`);
  }
}
