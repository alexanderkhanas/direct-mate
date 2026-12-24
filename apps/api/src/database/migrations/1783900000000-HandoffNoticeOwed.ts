import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The team's notice about a handoff, kept on the conversation until a Telegram chat has it (`HandoffNoticesService`).
 *
 * It was sent once, from the turn that handed over: with Telegram down, or the process stopped, the agent was out of
 * the conversation and nobody knew. `handoff_notice` holds what it says (the contact's last words among it: cleared
 * once it is delivered, and by the personal-data scrub), `handoff_notice_at` when the handoff was,
 * `handoff_notice_due_at` when to try next.
 */
export class HandoffNoticeOwed1783900000000 implements MigrationInterface {
  name = 'HandoffNoticeOwed1783900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE conversations
        ADD COLUMN handoff_notice jsonb NULL,
        ADD COLUMN handoff_notice_at timestamptz NULL,
        ADD COLUMN handoff_notice_due_at timestamptz NULL
    `);
    await queryRunner.query(`
      CREATE INDEX idx_conversations_handoff_notice_due_at ON conversations (handoff_notice_due_at)
       WHERE handoff_notice_due_at IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX idx_conversations_handoff_notice_due_at`);
    await queryRunner.query(`
      ALTER TABLE conversations
        DROP COLUMN handoff_notice_due_at, DROP COLUMN handoff_notice_at, DROP COLUMN handoff_notice
    `);
  }
}
