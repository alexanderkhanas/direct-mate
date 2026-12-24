import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The team's lead card, owed until a Telegram chat has it (`LeadCardsService`).
 *
 * The card was sent once, from the turn that submitted the brief, and an addition once, from the turn that wrote it: a
 * Telegram outage, a restart or a turn dropped because the contact wrote again lost it. What is owed is now on the
 * brief: `card_due_at` when to try next, `card_owed_since` since when (it stays set on a card given up after 48 hours,
 * so a later addition starts again), `card_changes` what the contact added since the card was last right.
 *
 * Briefs from before the migration owe nothing. `notified_at` now says a card went out; on older rows it says only that
 * one was about to.
 */
export class LeadCardOwed1783800000000 implements MigrationInterface {
  name = 'LeadCardOwed1783800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE lead_briefs
        ADD COLUMN card_due_at timestamptz NULL,
        ADD COLUMN card_owed_since timestamptz NULL,
        ADD COLUMN card_changes jsonb NULL
    `);
    await queryRunner.query(`CREATE INDEX idx_lead_briefs_card_due_at ON lead_briefs (card_due_at) WHERE card_due_at IS NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX idx_lead_briefs_card_due_at`);
    await queryRunner.query(`
      ALTER TABLE lead_briefs DROP COLUMN card_changes, DROP COLUMN card_owed_since, DROP COLUMN card_due_at
    `);
  }
}
