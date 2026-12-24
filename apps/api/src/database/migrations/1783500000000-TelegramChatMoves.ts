import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Telegram groups that became supergroups. Some settings upgrade a basic group, and that gives it a new chat id: every
 * send to the old one fails from then on.
 *
 * One row per upgraded group, written by `TelegramService.chatMoved`, which also swaps the id in the stores'
 * `handoff_config`. The row stays, so a tap under a message from before the upgrade still counts for the store. Not
 * tied to a store: chat ids are Telegram's, and one group may serve several stores.
 */
export class TelegramChatMoves1783500000000 implements MigrationInterface {
  name = 'TelegramChatMoves1783500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE telegram_chat_moves (
        from_chat_id text NOT NULL PRIMARY KEY,
        to_chat_id text NOT NULL,
        moved_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE telegram_chat_moves`);
  }
}
