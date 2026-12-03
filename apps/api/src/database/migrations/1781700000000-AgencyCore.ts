import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The agency agent's core (docs/agency-agent, stage 2a).
 *
 * - `store_configs.agent_profile` may now be 'agency' as well as 'shop'.
 * - `conversation_traces.silent_reason`: why a turn sent nothing (the agent
 *   chose silence, or the store's agency config is invalid). Technical, so the
 *   personal-data scrub keeps it.
 * - `lead_briefs`: what the agency agent found out about a contact (kind,
 *   services, answers, contact, preferred call time), collected in the
 *   conversation and submitted to the team. One collecting brief per
 *   conversation, the order-draft pattern.
 *
 * Down refuses while any store has a profile other than 'shop': turning an
 * agency store into a shop would put the shop agent on its Direct, which is the
 * silent fallback the profile column exists to prevent.
 */
export class AgencyCore1781700000000 implements MigrationInterface {
  name = 'AgencyCore1781700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE store_configs DROP CONSTRAINT store_configs_agent_profile_check`);
    await queryRunner.query(`
      ALTER TABLE store_configs
        ADD CONSTRAINT store_configs_agent_profile_check CHECK (agent_profile IN ('shop', 'agency'))
    `);
    await queryRunner.query(`ALTER TABLE conversation_traces ADD COLUMN silent_reason text`);
    await queryRunner.query(`
      CREATE TABLE lead_briefs (
        id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        kind text CONSTRAINT lead_briefs_kind_check CHECK (kind IN ('client', 'job_seeker', 'vendor')),
        status text NOT NULL DEFAULT 'collecting'
          CONSTRAINT lead_briefs_status_check CHECK (status IN ('collecting', 'submitted', 'expired')),
        services text[] NOT NULL DEFAULT '{}',
        answers jsonb NOT NULL DEFAULT '{}'::jsonb,
        referral boolean NOT NULL DEFAULT false,
        contact_telegram text,
        contact_phone text,
        contact_name text,
        contact_instagram_ok boolean NOT NULL DEFAULT false,
        preferred_call_time text,
        summary text,
        details_sent text[] NOT NULL DEFAULT '{}',
        submitted_at timestamptz,
        notified_at timestamptz,
        followup_conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
        followup_notified_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX lead_briefs_one_collecting ON lead_briefs (conversation_id) WHERE status = 'collecting'`,
    );
    await queryRunner.query(
      `CREATE INDEX lead_briefs_submitted_by_customer ON lead_briefs (tenant_id, customer_id, submitted_at DESC)
         WHERE status = 'submitted'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM store_configs WHERE agent_profile <> 'shop') THEN
          RAISE EXCEPTION 'Stores with an agent profile other than shop exist: move or delete them before reverting';
        END IF;
      END $$
    `);
    await queryRunner.query(`DROP TABLE lead_briefs`);
    await queryRunner.query(`ALTER TABLE conversation_traces DROP COLUMN silent_reason`);
    await queryRunner.query(`ALTER TABLE store_configs DROP CONSTRAINT store_configs_agent_profile_check`);
    await queryRunner.query(`
      ALTER TABLE store_configs
        ADD CONSTRAINT store_configs_agent_profile_check CHECK (agent_profile IN ('shop'))
    `);
  }
}
