import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «/stop» and «/resume» in the store's Telegram chat (docs/agency-agent, stage 6): the team pauses the AI agent at
 * once and switches it back on to the mode it had.
 *
 * - `store_configs.stopped_from_mode`: the mode the store had when it was paused (by «/stop», or in the admin), so
 *   «/resume» knows what to return to. Cleared by any later mode change.
 * - `stopped_at`: when «/stop» paused it (null for a pause set in the admin): the admin says so, and «/resume» picks
 *   up the conversations whose contact wrote since.
 * - `stop_reminded_at`: the one reminder that the store is still paused, two hours after «/stop».
 */
export class StoreStop1782700000000 implements MigrationInterface {
  name = 'StoreStop1782700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE store_configs
         ADD COLUMN stopped_from_mode VARCHAR(20) NULL,
         ADD COLUMN stopped_at timestamptz NULL,
         ADD COLUMN stop_reminded_at timestamptz NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE store_configs
         DROP COLUMN stop_reminded_at,
         DROP COLUMN stopped_at,
         DROP COLUMN stopped_from_mode`,
    );
  }
}
