import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A reply for Instagram is now saved as `delivery_status = 'sending'` and becomes `sent` or `failed` once Meta has
 * answered. One that stays `sending` was cut off between the two (`ReplyRecoveryService.unsent`); this index is how the
 * check that runs every minute finds it without reading the table.
 */
export class UnsentReplies1783700000000 implements MigrationInterface {
  name = 'UnsentReplies1783700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE INDEX idx_messages_sending ON messages (created_at) WHERE delivery_status = 'sending'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX idx_messages_sending`);
  }
}
