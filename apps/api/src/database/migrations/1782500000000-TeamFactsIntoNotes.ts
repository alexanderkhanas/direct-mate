import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The agency team's store-wide answers (`team_facts`, scope `store`) become lines in the agency's notes
 * (`store_configs.knowledge_doc`), under «# Відповіді команди», one «- №N · …» line each in number order: from now on
 * the notes are the one place for what the agent knows about the agency, and the bot writes there (stage 3c,
 * `notes-facts.ts`). The rows stay as history; nothing reads their text for the prompt any more. Facts about one lead
 * don't move. Down leaves the notes as they are (the owner may have edited them since).
 */
export class TeamFactsIntoNotes1782500000000 implements MigrationInterface {
  name = 'TeamFactsIntoNotes1782500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE store_configs sc
         SET knowledge_doc = concat_ws(E'\\n\\n', NULLIF(btrim(sc.knowledge_doc), ''), E'# Відповіді команди\\n' || f.lines),
             updated_at = now()
        FROM (SELECT tenant_id,
                     string_agg('- №' || number || ' · ' || regexp_replace(btrim(text), '\\s+', ' ', 'g'), E'\\n' ORDER BY number) AS lines
                FROM team_facts
               WHERE scope = 'store' AND removed_at IS NULL AND text IS NOT NULL AND btrim(text) <> ''
               GROUP BY tenant_id) f
       WHERE sc.tenant_id = f.tenant_id
         AND position('# Відповіді команди' IN coalesce(sc.knowledge_doc, '')) = 0
    `);
  }

  public async down(): Promise<void> {
    // The lines stay in the notes: removing them could take the owner's edits with them.
  }
}
