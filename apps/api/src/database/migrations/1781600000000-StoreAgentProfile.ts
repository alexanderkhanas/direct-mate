import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which agent answers for a store (`modules/agent/profiles`): `store_configs.agent_profile`.
 *
 * A typed column rather than a `flow_config` key: a malformed JSON value there falls back to a default silently,
 * which here would put the wrong agent on a store's Direct. Only the shop agent exists, so the CHECK allows only
 * 'shop'; the stage that adds another profile widens this named constraint in the same deploy as its code.
 */
export class StoreAgentProfile1781600000000 implements MigrationInterface {
  name = 'StoreAgentProfile1781600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE store_configs
        ADD COLUMN agent_profile text NOT NULL DEFAULT 'shop'
        CONSTRAINT store_configs_agent_profile_check CHECK (agent_profile IN ('shop'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE store_configs DROP COLUMN agent_profile`);
  }
}
