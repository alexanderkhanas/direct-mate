import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import type { AgencyNotes, BackgroundKind, BackgroundSource, BackgroundStage, LastFrom, WaitingOn } from '../background-kinds';

/**
 * What happened in a contact's Instagram conversation with the store before the agency agent joined (stage 5a): the
 * conclusions of one read, never the messages. Raw SQL in `ContactBackgroundsService`; see the migration
 * `1782300000000-ContactBackgrounds` for what each column holds and who clears it.
 */
@Entity('contact_backgrounds')
@Unique(['tenantId', 'channel', 'externalUserId'])
export class ContactBackground {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'text', default: 'instagram' })
  channel!: string;

  /** The contact's Instagram id, as `customers.external_user_id` holds it. */
  @Column({ type: 'text' })
  externalUserId!: string;

  /** For the owner's review; the personal-data scrub clears it N days after the read. */
  @Column({ type: 'text', nullable: true })
  username!: string | null;

  @Column({ type: 'text' })
  kind!: BackgroundKind;

  @Column({ type: 'text', nullable: true })
  stage!: BackgroundStage | null;

  @Column({ type: 'text', nullable: true })
  waitingOn!: WaitingOn | null;

  /** Who wrote the last message read. */
  @Column({ type: 'text', nullable: true })
  lastFrom!: LastFrom | null;

  @Column({ type: 'text', nullable: true })
  summary!: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  agreed!: string[];

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  openItems!: string[];

  /** What the agency's own messages showed about how it works (the batch only): the settings draft is made from these. */
  @Column({ type: 'jsonb', nullable: true })
  agencyNotes!: AgencyNotes | null;

  @Column({ type: 'timestamptz', nullable: true })
  lastMessageAt!: Date | null;

  /** Meta's `updated_time` of the conversation when it was read: a later batch skips it while unchanged. */
  @Column({ type: 'timestamptz', nullable: true })
  threadUpdatedAt!: Date | null;

  @Column({ type: 'int', default: 0 })
  messagesRead!: number;

  @Column({ type: 'text' })
  source!: BackgroundSource;

  @Column({ type: 'text', nullable: true })
  model!: string | null;

  @Column({ type: 'timestamptz' })
  readAt!: Date;

  /** The owner forgot it («Забути»): the text is gone and neither read fills it again. */
  @Column({ type: 'timestamptz', nullable: true })
  hiddenAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
