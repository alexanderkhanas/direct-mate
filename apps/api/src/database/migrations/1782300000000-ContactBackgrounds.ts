import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What happened in a store's Direct before the agency agent joined (docs/agency-agent, stage 5a).
 *
 * - `contact_backgrounds`: one row per contact whose earlier Instagram conversation was read: the store's newest
 *   conversations at once (`source` batch, the setup's history import), or one contact's when they first write
 *   (`first_contact`). Only the conclusions are kept, never the messages: who the contact looked like (`kind`, the
 *   engagement screen's verdicts, or `no_words`), how far it went (`stage`), whose move it was (`waiting_on`, and
 *   `last_from`, who wrote last), a short summary, what was settled and what was left open, with personal data
 *   removed. Team, personal, spam and unclear rows keep the label only. Keyed by the contact's Instagram id
 *   (`customers.external_user_id`), so a row needs no customer record. `username` is for the owner's review; the
 *   personal-data scrub clears it N days after the read. `hidden_at`: the owner forgot the row («Забути»): its text is
 *   gone and neither read fills it again. Withdrawing the read permission deletes every row of the store.
 *   `agency_notes` (the batch only): what the agency's own messages in that conversation show about how it works
 *   (services and the prices it quoted, «що входить», its questions, what it declined, the call, its replies to job
 *   seekers and vendors, one example exchange), cleaned of personal data; the import groups them into a settings draft.
 * - `customers.background_checked_at`: the contact's earlier conversation was looked for once, found or not, so a
 *   contact is checked once.
 */
export class ContactBackgrounds1782300000000 implements MigrationInterface {
  name = 'ContactBackgrounds1782300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE contact_backgrounds (
        id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        channel text NOT NULL DEFAULT 'instagram',
        external_user_id text NOT NULL,
        username text,
        kind text NOT NULL CONSTRAINT contact_backgrounds_kind_check CHECK (kind IN
          ('client', 'client_in_work', 'job_seeker', 'vendor', 'team', 'personal', 'spam', 'unclear', 'no_words')),
        stage text CONSTRAINT contact_backgrounds_stage_check CHECK (stage IN
          ('new', 'talking', 'offer_made', 'call_planned', 'moved', 'in_work', 'closed')),
        waiting_on text CONSTRAINT contact_backgrounds_waiting_check CHECK (waiting_on IN ('agency', 'contact', 'nobody')),
        last_from text CONSTRAINT contact_backgrounds_last_from_check CHECK (last_from IN ('contact', 'agency')),
        summary text,
        agreed jsonb NOT NULL DEFAULT '[]'::jsonb,
        open_items jsonb NOT NULL DEFAULT '[]'::jsonb,
        agency_notes jsonb,
        last_message_at timestamptz,
        thread_updated_at timestamptz,
        messages_read integer NOT NULL DEFAULT 0,
        source text NOT NULL CONSTRAINT contact_backgrounds_source_check CHECK (source IN ('batch', 'first_contact')),
        model text,
        read_at timestamptz NOT NULL DEFAULT now(),
        hidden_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT contact_backgrounds_contact UNIQUE (tenant_id, channel, external_user_id)
      )
    `);
    await queryRunner.query(`CREATE INDEX contact_backgrounds_by_store ON contact_backgrounds (tenant_id, last_message_at DESC)`);
    await queryRunner.query(`ALTER TABLE customers ADD COLUMN background_checked_at timestamptz NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE customers DROP COLUMN background_checked_at`);
    await queryRunner.query(`DROP TABLE contact_backgrounds`);
  }
}
