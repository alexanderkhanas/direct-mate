import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hybrid mode (docs/agency-agent, stage 6): the AI agent's reply waits for the team's approval in Telegram.
 *
 * - `reply_drafts`: one row per reply the agent drafted and held. `outcome` is what the turn runner needs to commit
 *   it later (the reply, the staged effects); it is dropped as soon as the draft closes. `contact_words`,
 *   `reply_text`, `extras` (what else goes with the reply, in the card's words) and `feedback` (the team's words that
 *   asked for a rework of this draft) are what the Telegram card shows; the personal-data scrub clears them with the
 *   conversation.
 * - `status`: `pending` (the card waits for a tap), `approved` (waits for `send_not_before`), `rework` (the team wrote
 *   what to change; the next turn drafts again), `sending`; closed: `sent`, `skipped` («Не надсилати»), `replaced`
 *   (by its rework), `stale` (the contact wrote again, or the team answered an open question), `cancelled` (a manager
 *   wrote in the Direct, the store was paused or left hybrid mode), `expired` (Instagram's 24 hours), `failed`.
 *   `close_reason` says which.
 * - `mode`: `live` went to Telegram; `demo` (the simulator) is only recorded.
 * - `send_not_before`: the contact's first unanswered message plus the store's reply delay; null sends on approval.
 * - `telegram_messages`: the card in each chat, edited in place as the draft's state changes; `reminder_messages`:
 *   the reminders, so a reply to one also counts as feedback on the draft.
 * - One open draft per conversation (the partial unique index).
 */
export class ReplyDrafts1782800000000 implements MigrationInterface {
  name = 'ReplyDrafts1782800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE reply_drafts (
        id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        mode text NOT NULL CONSTRAINT reply_drafts_mode_check CHECK (mode IN ('live', 'demo')),
        status text NOT NULL CONSTRAINT reply_drafts_status_check CHECK (status IN (
          'pending', 'approved', 'rework', 'sending',
          'sent', 'skipped', 'replaced', 'stale', 'cancelled', 'expired', 'failed')),
        close_reason text,
        contact_words text,
        reply_text text,
        extras jsonb NOT NULL DEFAULT '[]'::jsonb,
        outcome jsonb,
        feedback text,
        feedback_by text,
        replaces_id uuid REFERENCES reply_drafts(id) ON DELETE SET NULL,
        round integer NOT NULL DEFAULT 0,
        turn_started_at timestamptz NOT NULL,
        send_not_before timestamptz,
        approved_at timestamptz,
        approved_by text,
        sent_at timestamptz,
        closed_at timestamptz,
        reminded_at timestamptz,
        late_reminded_at timestamptz,
        telegram_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
        reminder_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
        trace_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX reply_drafts_one_open ON reply_drafts (conversation_id)
        WHERE status IN ('pending', 'approved', 'rework', 'sending')`,
    );
    await queryRunner.query(
      `CREATE INDEX reply_drafts_open_by_store ON reply_drafts (tenant_id)
        WHERE status IN ('pending', 'approved', 'rework', 'sending')`,
    );
    await queryRunner.query(`CREATE INDEX reply_drafts_by_conversation ON reply_drafts (conversation_id, created_at DESC)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE reply_drafts`);
    // A store left in hybrid mode has no mode the older code knows: it stops answering until someone picks one.
    await queryRunner.query(`UPDATE store_configs SET operating_mode = 'paused' WHERE operating_mode = 'hybrid'`);
    await queryRunner.query(`UPDATE store_configs SET stopped_from_mode = NULL WHERE stopped_from_mode = 'hybrid'`);
  }
}
