import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** `pending`: a checkout nobody paid yet. `expired`: never paid. The rest were paid at least once. */
export type BillingStatus = 'pending' | 'active' | 'past_due' | 'cancelled' | 'expired';

/** One Mono subscription: a checkout, and once paid, the monthly charges it makes. See the migration `Billing`. */
@Entity('billing_subscriptions')
export class BillingSubscription {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Null once the store is deleted. */
  @Column({ type: 'uuid', nullable: true })
  tenantId!: string | null;

  @Column({ type: 'text' })
  planType!: string;

  /** Kopiyky a month, as agreed at checkout: Mono keeps charging this when the plan's price changes. */
  @Column({ type: 'int' })
  amount!: number;

  @Column({ type: 'int', default: 980 })
  currency!: number;

  @Column({ type: 'int', nullable: true })
  conversationLimit!: number | null;

  @Column({ type: 'text', nullable: true })
  monoSubscriptionId!: string | null;

  @Column({ type: 'text', default: 'pending' })
  status!: BillingStatus;

  /** The end of the month last paid for. */
  @Column({ type: 'timestamptz', nullable: true })
  paidUntil!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  /** Mono must still be told to stop charging this one; retried hourly. */
  @Column({ type: 'timestamptz', nullable: true })
  cancelOwedSince!: Date | null;

  /** When Mono was last asked about it. */
  @Column({ type: 'timestamptz', nullable: true })
  checkedAt!: Date | null;

  /** Messages already sent, so each goes once. */
  @Column({ type: 'text', array: true, default: '{}' })
  notified!: string[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
