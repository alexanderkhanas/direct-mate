import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Learning mode keeps a customer's message and the manager's reply as a pair (`extracted_conversation_fragments`,
 * `source` live_observation) for the owner to review on «Навчання». The pair now names its conversation, so the
 * personal-data scrub cleans it with the conversation's messages (known names and phones, then the patterns), and it
 * goes when the conversation does. Pairs saved before this have no conversation: none belongs to a store with the
 * scrub on.
 */
export class LearningFragmentConversation1782400000000 implements MigrationInterface {
  name = 'LearningFragmentConversation1782400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE extracted_conversation_fragments
         ADD COLUMN conversation_id uuid NULL REFERENCES conversations(id) ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `CREATE INDEX extracted_conversation_fragments_conversation ON extracted_conversation_fragments (conversation_id)
        WHERE conversation_id IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX extracted_conversation_fragments_conversation`);
    await queryRunner.query(`ALTER TABLE extracted_conversation_fragments DROP COLUMN conversation_id`);
  }
}
