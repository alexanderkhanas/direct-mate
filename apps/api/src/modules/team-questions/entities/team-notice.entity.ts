import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { TeamQuestionMessage } from './team-question.entity';

/**
 * What the agency agent passed to the store's team in Telegram about a current client (`tell_team`, stage 3e): edits,
 * an approval to publish, materials, anything the team must act on with no answer expected. Not numbered: the team
 * replies to the client in Direct, not with `/answer`. Raw SQL in `TeamQuestionsService`; the personal-data scrub
 * clears `text` and `contactWords` with the conversation.
 */
@Entity('team_notices')
export class TeamNotice {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  conversationId!: string;

  @Column({ type: 'uuid' })
  customerId!: string;

  /** `live`: sent to the store's Telegram chats; `demo` (test chat, simulator): recorded only. */
  @Column({ type: 'text' })
  mode!: 'live' | 'demo';

  /** The agent's note: what the team needs to know or do. */
  @Column({ type: 'text', nullable: true })
  text!: string | null;

  /** What the client wrote, quoted for the team. */
  @Column({ type: 'text', nullable: true })
  contactWords!: string | null;

  /** Where it went in Telegram. */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  telegramMessages!: TeamQuestionMessage[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
