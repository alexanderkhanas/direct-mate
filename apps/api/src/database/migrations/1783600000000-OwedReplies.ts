import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A reply we owe, remembered until a turn has settled it (`ReplyRecoveryService`).
 *
 * `reply_due_at` is cleared when the poller claims a conversation, so a process that died while answering left no
 * sign of it: the contact was never answered. `reply_owed_since` is set in the statement that saves the contact's
 * message, renewed by the claim, and cleared once the turn has ended. What stays marked is answered again, up to
 * three times (`reply_recoveries`).
 *
 * Conversations from before the migration stay unmarked: nothing old is answered by it.
 */
export class OwedReplies1783600000000 implements MigrationInterface {
  name = 'OwedReplies1783600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE conversations
        ADD COLUMN reply_owed_since timestamptz NULL,
        ADD COLUMN reply_recoveries smallint NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      CREATE INDEX idx_conversations_reply_owed_since ON conversations (reply_owed_since) WHERE reply_owed_since IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX idx_conversations_reply_owed_since`);
    await queryRunner.query(`ALTER TABLE conversations DROP COLUMN reply_recoveries, DROP COLUMN reply_owed_since`);
  }
}
