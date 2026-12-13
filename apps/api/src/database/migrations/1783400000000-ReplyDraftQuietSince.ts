import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A reminder held for the team's approval (docs/agency-agent, stage 7): its card says it is a reminder and since when
 * the contact hasn't answered, in every state the card is rewritten to.
 *
 * - `reply_drafts.quiet_since`: the agent's message the contact hadn't answered; null for a reply to the contact.
 */
export class ReplyDraftQuietSince1783400000000 implements MigrationInterface {
  name = 'ReplyDraftQuietSince1783400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE reply_drafts ADD COLUMN quiet_since timestamptz`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE reply_drafts DROP COLUMN quiet_since`);
  }
}
