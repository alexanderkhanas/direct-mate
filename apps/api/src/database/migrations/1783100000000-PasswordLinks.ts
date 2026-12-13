import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Password links (there is no password reset by email yet): an operator runs `npm run password-link[:prod] --
 * --email …` and sends the owner the link it prints; the public page `/set-password` lets them choose a password, once.
 * Using it also reactivates the account and ends its other sessions.
 *
 * - `password_links`: one row per link, the token kept as a sha256 (like `handoff_tokens`), for one user, until it
 *   expires or is used. Using one closes the user's other open links.
 */
export class PasswordLinks1783100000000 implements MigrationInterface {
  name = 'PasswordLinks1783100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE password_links (
        token_hash text PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX password_links_by_user ON password_links (user_id) WHERE used_at IS NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE password_links`);
  }
}
