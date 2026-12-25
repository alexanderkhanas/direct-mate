import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** One charge Mono made or tried to make. It has no id at Mono: `chargedAt` tells a subscription's charges apart. */
@Entity('billing_payments')
export class BillingPayment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  billingSubscriptionId!: string;

  @Column({ type: 'uuid', nullable: true })
  tenantId!: string | null;

  /** Kopiyky. */
  @Column({ type: 'int' })
  amount!: number;

  @Column({ type: 'int', default: 980 })
  currency!: number;

  /** Mono's own word: `success`, `failure`, `new`, … (`paymentState`). */
  @Column({ type: 'text' })
  status!: string;

  @Column({ type: 'timestamptz' })
  chargedAt!: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
