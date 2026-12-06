import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Conversation } from './conversation.entity';

@Entity('customers')
@Unique(['tenantId', 'channel', 'externalUserId'])
export class Customer {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  @Index()
  tenantId!: string;

  @Column({ type: 'text', default: 'instagram' })
  channel!: string;

  @Column({ type: 'text' })
  externalUserId!: string;

  @Column({ type: 'text', nullable: true })
  username!: string | null;

  @Column({ type: 'text', nullable: true })
  fullName!: string | null;

  @Column({ type: 'text', nullable: true })
  phone!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata!: Record<string, unknown> | null;

  @Column({ type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null;

  /**
   * The agency agent (stage 3a): `mute` never answers this contact, `engage` answers without the screen, null lets
   * the rules decide (`EngagementService`). Written only by the never-answer list, a team tap in Telegram and an undo
   * in the admin; never by the contact's words. Codes and dates only, so the personal-data scrub keeps them.
   */
  @Column({ type: 'text', nullable: true })
  agentStanding!: 'mute' | 'engage' | null;

  /**
   * `never_answer_list`, `team_not_lead`, `team_yes`, `team_no`, and since 3b `manager_owned`, `manager_released`:
   * a code, never free text.
   */
  @Column({ type: 'text', nullable: true })
  agentStandingReason!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  agentStandingAt!: Date | null;

  /** When the team was last asked «Відповідати цьому контакту?» about them (at most once a week). */
  @Column({ type: 'timestamptz', nullable: true })
  engageAskedAt!: Date | null;

  /** When the team was asked «Цей чат завжди вестиме менеджер?» about them, after a manager's first reply (once). */
  @Column({ type: 'timestamptz', nullable: true })
  ownershipAskedAt!: Date | null;

  /**
   * The agency agent looked for this contact's earlier Instagram conversation once, when they first wrote (stage 5a,
   * `FirstContactReader`), found or not. A failure leaves it unset, so the next message tries again.
   */
  @Column({ type: 'timestamptz', nullable: true })
  backgroundCheckedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  @OneToMany(() => Conversation, (c) => c.customer)
  conversations!: Conversation[];
}
