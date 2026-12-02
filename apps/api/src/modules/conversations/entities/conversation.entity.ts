import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ConversationStatus } from '@direct-mate/shared';
import { Customer } from './customer.entity';
import { Message } from './message.entity';
import { ConversationState } from './conversation-state.entity';

@Entity('conversations')
@Index(['tenantId'])
@Index(['customerId'])
@Index(['status'])
@Index(['lastMessageAt'])
export class Conversation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  customerId!: string;

  @Column({ type: 'text', default: 'instagram' })
  channel!: string;

  @Column({ type: 'text', nullable: true })
  channelAccountId!: string | null;

  @Column({ type: 'text', default: ConversationStatus.Active })
  status!: ConversationStatus;

  @Column({ type: 'boolean', default: false })
  needsHandoff!: boolean;

  @Column({ type: 'text', nullable: true })
  handoffReason!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  lastMessageAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  autoResumeAt!: Date | null;

  /**
   * Processing lease: a run claims the conversation until this time, so two
   * runs never answer the same thread. Expires on its own if a run dies.
   */
  @Column({ type: 'timestamptz', nullable: true })
  processingUntil!: Date | null;

  /**
   * Instagram debounce: when the bot should answer. Each inbound message
   * pushes it out; the poller claims due conversations atomically.
   */
  @Column({ type: 'timestamptz', nullable: true })
  replyDueAt!: Date | null;

  /** The last run was dropped because the customer wrote again; the re-run sends what it writes. */
  @Column({ type: 'boolean', default: false })
  replyRerun!: boolean;

  /**
   * When the store's personal-data scrub last went through this conversation
   * (`modules/privacy`): its messages, traces and checkout details no longer
   * hold the customer's personal data, as of then.
   */
  @Column({ type: 'timestamptz', nullable: true })
  personalDataScrubbedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Customer, (c) => c.conversations)
  @JoinColumn({ name: 'customer_id' })
  customer!: Customer;

  @OneToMany(() => Message, (m) => m.conversation)
  messages!: Message[];

  @OneToOne(() => ConversationState, (s) => s.conversation)
  state!: ConversationState;
}
