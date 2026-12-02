import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The personal-data scrub, per store (`modules/privacy`).
 *
 * - `tenant_settings.personal_data_scrub_days`: once a conversation has been
 *   quiet this many days, the customer's personal data is taken out of it.
 *   Null (every store, until set) means off.
 * - `conversations.personal_data_scrubbed_at`: when the scrub last went
 *   through it; a conversation with messages after that is due again.
 */
export class PersonalDataScrub1781500000000 implements MigrationInterface {
  name = 'PersonalDataScrub1781500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tenant_settings
        ADD COLUMN personal_data_scrub_days integer NULL
        CONSTRAINT tenant_settings_personal_data_scrub_days_check CHECK (personal_data_scrub_days BETWEEN 1 AND 365)
    `);
    await queryRunner.query(`ALTER TABLE conversations ADD COLUMN personal_data_scrubbed_at timestamptz NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE conversations DROP COLUMN personal_data_scrubbed_at`);
    await queryRunner.query(`ALTER TABLE tenant_settings DROP COLUMN personal_data_scrub_days`);
  }
}
