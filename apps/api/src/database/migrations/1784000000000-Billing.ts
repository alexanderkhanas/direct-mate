import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Payments through Mono's monthly subscriptions (`BillingService`).
 *
 * `subscription_plans` keeps one row per store: the plan it is on now. Every checkout gets its own row here, so
 * opening one doesn't touch the plan a store already pays for, and after a change of plan the old subscription is
 * still known until Mono confirms it is cancelled (`cancel_owed_since`).
 *
 * Mono gives a payment no id: a subscription's payments are told apart by when they were charged. Both tables outlive
 * the store (its id is cleared): they are the record of the money.
 */
export class Billing1784000000000 implements MigrationInterface {
  name = 'Billing1784000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE billing_subscriptions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NULL REFERENCES tenants(id) ON DELETE SET NULL,
        plan_type text NOT NULL,
        amount integer NOT NULL,
        currency integer NOT NULL DEFAULT 980,
        conversation_limit integer NULL,
        mono_subscription_id text NULL UNIQUE,
        status text NOT NULL DEFAULT 'pending',
        paid_until timestamptz NULL,
        cancelled_at timestamptz NULL,
        cancel_owed_since timestamptz NULL,
        checked_at timestamptz NULL,
        notified text[] NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_billing_subscriptions_status CHECK (status IN ('pending', 'active', 'past_due', 'cancelled', 'expired'))
      )
    `);
    await queryRunner.query(`CREATE INDEX idx_billing_subscriptions_tenant ON billing_subscriptions (tenant_id)`);
    await queryRunner.query(`CREATE INDEX idx_billing_subscriptions_status ON billing_subscriptions (status)`);
    await queryRunner.query(`
      CREATE TABLE billing_payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        billing_subscription_id uuid NOT NULL REFERENCES billing_subscriptions(id),
        tenant_id uuid NULL REFERENCES tenants(id) ON DELETE SET NULL,
        amount integer NOT NULL,
        currency integer NOT NULL DEFAULT 980,
        status text NOT NULL,
        charged_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_billing_payments_charge UNIQUE (billing_subscription_id, charged_at)
      )
    `);
    await queryRunner.query(`CREATE INDEX idx_billing_payments_tenant ON billing_payments (tenant_id, charged_at DESC)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE billing_payments`);
    await queryRunner.query(`DROP TABLE billing_subscriptions`);
  }
}
