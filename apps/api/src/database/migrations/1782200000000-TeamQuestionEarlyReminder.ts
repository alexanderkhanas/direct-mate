import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The agency agent checks with its team silently (docs/agency-agent, stage 3f): the contact gets nothing until the
 * team answers, so the team is reminded sooner.
 *
 * - `team_questions.early_reminded_at`: the one reminder an hour after a live question still open («клієнт чекає вже
 *   годину й поки нічого не отримав»), claimed in one UPDATE by the 10-minute check. The 20-hour reminder keeps
 *   `reminded_at`.
 */
export class TeamQuestionEarlyReminder1782200000000 implements MigrationInterface {
  name = 'TeamQuestionEarlyReminder1782200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE team_questions ADD COLUMN early_reminded_at timestamptz NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE team_questions DROP COLUMN early_reminded_at`);
  }
}
