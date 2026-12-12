import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The team's lead card stays the one current version of a brief (docs/agency-agent): what a lead adds later is edited
 * into the card, with a one-line reply under it, instead of a new «➕ Доповнення до заявки» each time.
 *
 * - `lead_briefs.telegram_messages`: the card's message in each of the store's chats (`[{ chatId, messageId }]`), as
 *   `reply_drafts.telegram_messages` keeps its card. Null for a card sent before this, or never sent (demo): an
 *   addition to it still goes as its own message.
 */
export class LeadCardMessages1782900000000 implements MigrationInterface {
  name = 'LeadCardMessages1782900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE lead_briefs ADD COLUMN telegram_messages jsonb NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE lead_briefs DROP COLUMN telegram_messages`);
  }
}
