import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Questions the team said not to ask in this conversation (hybrid mode feedback, docs/agency-agent stage 6): the agent
 * saves their keys with `update_brief`'s `skip`, and the brief stops listing them as still to ask, so the agent's
 * context and the team's feedback no longer disagree.
 *
 * - `lead_briefs.skipped`: keys of «What to find out» (`qualification[].key`), each once.
 */
export class LeadBriefSkipped1783000000000 implements MigrationInterface {
  name = 'LeadBriefSkipped1783000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE lead_briefs ADD COLUMN skipped text[] NOT NULL DEFAULT '{}'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE lead_briefs DROP COLUMN skipped`);
  }
}
