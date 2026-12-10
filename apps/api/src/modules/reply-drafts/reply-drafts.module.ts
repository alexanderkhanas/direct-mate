import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { ReplyDraft } from './entities/reply-draft.entity';
import { ReplyDraftsService } from './reply-drafts.service';

/**
 * Hybrid mode (docs/agency-agent, stage 6): the AI agent's replies held for the team's approval in Telegram. Used by
 * the turn runner (it hands a held reply over and commits an approved one), the Instagram channel (what to do next in
 * a conversation, a manager's or the contact's message closing a draft), the store's mode (a pause cancels what is
 * held) and the simulator. Imports only the Telegram module, so any of them can import it.
 */
@Module({
  imports: [TypeOrmModule.forFeature([ReplyDraft]), NotificationsModule],
  providers: [ReplyDraftsService],
  exports: [ReplyDraftsService],
})
export class ReplyDraftsModule {}
