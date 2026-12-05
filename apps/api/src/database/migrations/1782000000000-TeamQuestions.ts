import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The agency agent asks its team (docs/agency-agent, stage 3c).
 *
 * - `team_questions`: what the agent asked the store's team in Telegram (`ask_team`) when the services sheet and the
 *   notes didn't hold the answer, and what became of it. `number` is the store's own №, the one the team sees. One
 *   open question per conversation (a partial unique index). `mode`: `live` went to Telegram, `demo` (the test chat,
 *   the simulator) was only recorded. `question`, `contact_words` and `answer` hold what the contact and the team
 *   said: the personal-data scrub clears them with the conversation.
 * - `team_facts`: what the team's answers taught the agent, kept for one lead (`scope` contact, with the contact) or
 *   for the whole store. Numbered per store, like the questions. A removed or replaced fact keeps its row
 *   (`removed_at`), so a number never comes back. The scrub clears a lead's facts with the contact's data; store facts
 *   stay.
 */
export class TeamQuestions1782000000000 implements MigrationInterface {
  name = 'TeamQuestions1782000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE team_questions (
        id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        number integer NOT NULL,
        conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        mode text NOT NULL CONSTRAINT team_questions_mode_check CHECK (mode IN ('live', 'demo')),
        about text NOT NULL CONSTRAINT team_questions_about_check CHECK (about IN ('agency', 'contact')),
        question text,
        contact_words text,
        status text NOT NULL DEFAULT 'open'
          CONSTRAINT team_questions_status_check CHECK (status IN ('open', 'answered', 'taken', 'expired')),
        answer text,
        asked_at timestamptz NOT NULL DEFAULT now(),
        answered_at timestamptz,
        relayed_at timestamptz,
        reminded_at timestamptz,
        closed_at timestamptz,
        telegram_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT team_questions_number_unique UNIQUE (tenant_id, number)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX team_questions_one_open ON team_questions (conversation_id) WHERE status = 'open'`,
    );
    await queryRunner.query(`CREATE INDEX team_questions_open ON team_questions (tenant_id, asked_at) WHERE status = 'open'`);
    await queryRunner.query(`CREATE INDEX team_questions_by_conversation ON team_questions (conversation_id, asked_at DESC)`);

    await queryRunner.query(`
      CREATE TABLE team_facts (
        id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        number integer NOT NULL,
        scope text NOT NULL CONSTRAINT team_facts_scope_check CHECK (scope IN ('store', 'contact')),
        customer_id uuid REFERENCES customers(id) ON DELETE CASCADE,
        text text,
        question_id uuid REFERENCES team_questions(id) ON DELETE SET NULL,
        conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
        replaced_by uuid REFERENCES team_facts(id) ON DELETE SET NULL,
        kept_at timestamptz NOT NULL DEFAULT now(),
        removed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT team_facts_number_unique UNIQUE (tenant_id, number),
        CONSTRAINT team_facts_contact_check CHECK ((scope = 'contact') = (customer_id IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX team_facts_store ON team_facts (tenant_id, kept_at DESC) WHERE removed_at IS NULL AND scope = 'store'`,
    );
    await queryRunner.query(
      `CREATE INDEX team_facts_contact ON team_facts (customer_id, kept_at DESC) WHERE removed_at IS NULL AND scope = 'contact'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE team_facts`);
    await queryRunner.query(`DROP TABLE team_questions`);
  }
}
