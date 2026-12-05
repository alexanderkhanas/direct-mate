import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** For whom a fact holds: the whole store (every contact), or one contact (a lead). */
export type TeamFactScope = 'store' | 'contact';

/**
 * What the team's answers taught the agency agent (stage 3c): one self-contained line, kept for one lead or for the
 * whole store. The agent sees store facts after the store notes in its prompt, a lead's facts in that contact's turn
 * context. Removed or replaced facts keep their row (`removedAt`), so a number is never given twice. The scrub clears a
 * lead's fact (`text` null) with the contact's data; store facts stay until the team removes or replaces them.
 */
@Entity('team_facts')
export class TeamFact {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'integer' })
  number!: number;

  @Column({ type: 'text' })
  scope!: TeamFactScope;

  /** The lead a `contact` fact is about; null for a store fact. */
  @Column({ type: 'uuid', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text', nullable: true })
  text!: string | null;

  /** The question whose answer it came from. */
  @Column({ type: 'uuid', nullable: true })
  questionId!: string | null;

  /** The conversation it came from, when known. */
  @Column({ type: 'uuid', nullable: true })
  conversationId!: string | null;

  /** The newer fact that replaced it. */
  @Column({ type: 'uuid', nullable: true })
  replacedBy!: string | null;

  @Column({ type: 'timestamptz' })
  keptAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
