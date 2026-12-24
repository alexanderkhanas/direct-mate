import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { LeadChanges } from '../../agent/agent.types';

export type LeadKind = 'client' | 'job_seeker' | 'vendor';
export type LeadStatus = 'collecting' | 'submitted' | 'expired';

/**
 * What the agency agent found out about a contact in one conversation, and handed to the team (`submit_lead`).
 * One collecting brief per conversation (a partial unique index, the order-draft pattern); a submitted one is
 * updated in place when the contact writes again. Its contact, answers, summary and call time are personal data:
 * the personal-data scrub clears them (`CLEAR_BRIEFS`).
 */
@Entity('lead_briefs')
export class LeadBrief {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  conversationId!: string;

  @Column({ type: 'uuid' })
  customerId!: string;

  @Column({ type: 'text', nullable: true })
  kind!: LeadKind | null;

  @Column({ type: 'text', default: 'collecting' })
  status!: LeadStatus;

  /** Service keys from the store's agency config. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  services!: string[];

  /** Answers by question key (`qualification[].key`, or city, portfolio, details). */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  answers!: Record<string, string>;

  /** Another agency, or someone recommending the agency to a client. */
  @Column({ type: 'boolean', default: false })
  referral!: boolean;

  /** As the contact wrote it; the tool checks it is in their own words. */
  @Column({ type: 'text', nullable: true })
  contactTelegram!: string | null;

  @Column({ type: 'text', nullable: true })
  contactPhone!: string | null;

  @Column({ type: 'text', nullable: true })
  contactName!: string | null;

  /** The contact asked to be reached here in Instagram rather than by Telegram or phone. */
  @Column({ type: 'boolean', default: false })
  contactInstagramOk!: boolean;

  /** When a call suits them, in their words (no calendar before stage 4). */
  @Column({ type: 'text', nullable: true })
  preferredCallTime!: string | null;

  /** The agent's one or two sentences for the team. */
  @Column({ type: 'text', nullable: true })
  summary!: string | null;

  /** Questions (`qualification[].key`) the team said not to ask in this conversation: no longer still to ask. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  skipped!: string[];

  /** Services whose «що входить» text was sent in this conversation. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  detailsSent!: string[];

  @Column({ type: 'timestamptz', nullable: true })
  submittedAt!: Date | null;

  /** The team's card went out (live only). On briefs from before December 2026: was about to. */
  @Column({ type: 'timestamptz', nullable: true })
  notifiedAt!: Date | null;

  /** The conversation in which the team was last told that this lead wrote again. */
  @Column({ type: 'uuid', nullable: true })
  followupConversationId!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  followupNotifiedAt!: Date | null;

  /** The team's card in each chat, so what the lead adds later is edited into it (null: sent before, or never). */
  @Column({ type: 'jsonb', nullable: true })
  telegramMessages!: Array<{ chatId: string; messageId: number }> | null;

  /** The card, or an addition to it, is owed to the team: when to try next (`LeadCardsService`). Never for a demo brief. */
  @Column({ type: 'timestamptz', nullable: true })
  cardDueAt!: Date | null;

  /** Owed since then. Stays set on one given up after 48 hours. */
  @Column({ type: 'timestamptz', nullable: true })
  cardOwedSince!: Date | null;

  /** What the contact added since the team's card was last right. */
  @Column({ type: 'jsonb', nullable: true })
  cardChanges!: LeadChanges | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
