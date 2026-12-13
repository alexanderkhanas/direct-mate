import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A reminder to a lead who stopped answering the agent (docs/agency-agent, stage 7).
 *
 * - `follow_ups`: one row per conversation the 10-minute check found due a reminder (`FollowUpsService`); at most one
 *   per conversation (the unique index). It holds no text: the reminder itself is a message like any, and the
 *   personal-data scrub clears it with the conversation.
 * - `status`: `due` (the conversation's timer is set; the next turn is the reminder), `drafted` (hybrid mode: a draft
 *   waits for the team, `draft_id`; how it ended is the draft's), `sent`, `silent` (the agent saw nothing to remind
 *   about), `cancelled` (the contact or a manager wrote first, or the turn never ran), `failed` (the reminder turn failed:
 *   nothing was sent). `reason` says why for the last three.
 * - `quiet_since`: the agent's message the contact didn't answer. `answered_at`: the contact wrote after a sent reminder.
 * - `mode`: `live`; `demo` rows come from the simulator.
 */
export class FollowUps1783300000000 implements MigrationInterface {
  name = 'FollowUps1783300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE follow_ups (
        id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        mode text NOT NULL CONSTRAINT follow_ups_mode_check CHECK (mode IN ('live', 'demo')),
        status text NOT NULL CONSTRAINT follow_ups_status_check CHECK (status IN (
          'due', 'drafted', 'sent', 'silent', 'cancelled', 'failed')),
        reason text,
        quiet_since timestamptz NOT NULL,
        draft_id uuid REFERENCES reply_drafts(id) ON DELETE SET NULL,
        trace_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        done_at timestamptz,
        answered_at timestamptz
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX follow_ups_one_per_conversation ON follow_ups (conversation_id)`);
    await queryRunner.query(`CREATE INDEX follow_ups_by_store ON follow_ups (tenant_id, created_at DESC)`);
    await queryRunner.query(`CREATE INDEX follow_ups_open ON follow_ups (customer_id) WHERE status IN ('due', 'drafted', 'sent')`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE follow_ups`);
  }
}
