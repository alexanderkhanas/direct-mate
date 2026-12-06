import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type TeamQuestionStatus = 'open' | 'answered' | 'taken' | 'expired';
/** What the question is about, as the agent labelled it: the agency (an answer may hold for every client) or this contact. */
export type TeamQuestionAbout = 'agency' | 'contact';

/** A message of the question in one of the store's Telegram chats: a reply to it pins the answer to this question. */
export interface TeamQuestionMessage {
  chatId: string;
  messageId: number;
}

/**
 * What the agency agent asked the store's team in Telegram (`ask_team`, stage 3c), and what became of it: answered
 * (and later relayed to the contact), taken by a person («я сам відповім», or a manager writing in that Direct), or
 * expired with Instagram's 24-hour window. `number` is the store's own №. Raw SQL in `TeamQuestionsService`; the
 * personal-data scrub clears `question`, `contactWords` and `answer` with the conversation.
 */
@Entity('team_questions')
export class TeamQuestion {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'integer' })
  number!: number;

  @Column({ type: 'uuid' })
  conversationId!: string;

  @Column({ type: 'uuid' })
  customerId!: string;

  /** `live`: sent to the store's Telegram chats; `demo` (test chat, simulator): recorded only. */
  @Column({ type: 'text' })
  mode!: 'live' | 'demo';

  @Column({ type: 'text' })
  about!: TeamQuestionAbout;

  /** The agent's question for the team. */
  @Column({ type: 'text', nullable: true })
  question!: string | null;

  /** What the contact wrote, quoted for the team. */
  @Column({ type: 'text', nullable: true })
  contactWords!: string | null;

  @Column({ type: 'text', default: 'open' })
  status!: TeamQuestionStatus;

  /** What the agent tells the contact, as the team's answer was read. */
  @Column({ type: 'text', nullable: true })
  answer!: string | null;

  @Column({ type: 'timestamptz' })
  askedAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  answeredAt!: Date | null;

  /** The agent's reply with the answer was committed. */
  @Column({ type: 'timestamptz', nullable: true })
  relayedAt!: Date | null;

  /** The one reminder, 4 hours before Instagram's window closes. */
  @Column({ type: 'timestamptz', nullable: true })
  remindedAt!: Date | null;

  /** The reminder an hour after a live question, while the contact has had no reply (stage 3f). */
  @Column({ type: 'timestamptz', nullable: true })
  earlyRemindedAt!: Date | null;

  /** Taken by a person, or expired. */
  @Column({ type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  telegramMessages!: TeamQuestionMessage[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
