import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «Забули пароль?»: a reset link by email, beside the operator's password links (`npm run password-link`). Both live in
 * `password_links`; `purpose` tells them apart:
 * - `setup`: ours, sent by hand, up to 7 days; using it switches the account on.
 * - `reset`: emailed on request, 1 hour; works only for an active account and never switches one on.
 * The emails sent an hour per account are counted from these rows.
 */
export class PasswordResets1783200000000 implements MigrationInterface {
  name = 'PasswordResets1783200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE password_links ADD COLUMN purpose text NOT NULL DEFAULT 'setup' CHECK (purpose IN ('setup', 'reset'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM password_links WHERE purpose = 'reset'`);
    await queryRunner.query(`ALTER TABLE password_links DROP COLUMN purpose`);
  }
}
