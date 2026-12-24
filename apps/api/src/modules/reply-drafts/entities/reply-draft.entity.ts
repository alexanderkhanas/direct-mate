import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** A message the bot sent to a Telegram chat: where, and its id. */
export interface ReplyDraftMessage {
  chatId: string;
  messageId: number;
}

export const OPEN_DRAFT_STATUSES = ['pending', 'approved', 'rework', 'sending'] as const;
export type ReplyDraftStatus =
  | (typeof OPEN_DRAFT_STATUSES)[number]
  | 'sent'
  | 'skipped'
  | 'replaced'
  | 'stale'
  | 'cancelled'
  | 'expired'
  | 'failed';

/**
 * A reply the AI agent drafted and held for the team's approval in Telegram (hybrid mode, docs/agency-agent stage 6).
 * Raw SQL in `ReplyDraftsService`; the personal-data scrub clears the contact's words, the reply, the feedback and the
 * stored outcome with the conversation.
 */
@Entity('reply_drafts')
export class ReplyDraft {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  conversationId!: string;

  @Column({ type: 'uuid' })
  customerId!: string;

  /** `live`: the card went to the store's Telegram chats; `demo` (the simulator): recorded only. */
  @Column({ type: 'text' })
  mode!: 'live' | 'demo';

  @Column({ type: 'text' })
  status!: ReplyDraftStatus;

  /** Why a closed draft closed: `contact_wrote`, `team_answered`, `manager`, `paused`, `mode`, `no_reply`, … */
  @Column({ type: 'text', nullable: true })
  closeReason!: string | null;

  /** What the contact wrote, quoted for the team. */
  @Column({ type: 'text', nullable: true })
  contactWords!: string | null;

  /** The drafted reply, as the card shows it. */
  @Column({ type: 'text', nullable: true })
  replyText!: string | null;

  /** What else goes with the reply, one line each, in the card's words. */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  extras!: string[];

  /** What the turn runner commits on approval; dropped when the draft closes. */
  @Column({ type: 'jsonb', nullable: true })
  outcome!: Record<string, unknown> | null;

  /** The team's words that asked for a rework of this draft. */
  @Column({ type: 'text', nullable: true })
  feedback!: string | null;

  @Column({ type: 'text', nullable: true })
  feedbackBy!: string | null;

  /** The draft this one reworks. */
  @Column({ type: 'uuid', nullable: true })
  replacesId!: string | null;

  /** 0 for the first draft, 1 for its first rework, … */
  @Column({ type: 'integer', default: 0 })
  round!: number;

  /** When the turn that drafted it started: a message from the contact after it makes the draft stale. */
  @Column({ type: 'timestamptz' })
  turnStartedAt!: Date;

  /** The earliest an approved reply may go: the store's reply delay. Null: on approval. */
  @Column({ type: 'timestamptz', nullable: true })
  sendNotBefore!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @Column({ type: 'text', nullable: true })
  approvedBy!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  sentAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  remindedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  lateRemindedAt!: Date | null;

  /** The card in each chat. */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  telegramMessages!: ReplyDraftMessage[];

  /** The reminders sent about it and the «що змінити?» questions: a reply to one is feedback on the draft too. */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  reminderMessages!: ReplyDraftMessage[];

  @Column({ type: 'uuid', nullable: true })
  traceId!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
