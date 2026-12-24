import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Conversation } from './entities/conversation.entity';
import { Customer } from './entities/customer.entity';
import { Message } from './entities/message.entity';
import { ConversationState } from './entities/conversation-state.entity';
import { ConversationTrace } from './entities/conversation-trace.entity';
import { StoreConfig } from '../engine/entities/store-config.entity';
import { ConversationsService } from './conversations.service';
import { ConversationTracesService } from './conversation-traces.service';
import { ConversationsController } from './conversations.controller';
import { ConversationReplyController } from './conversation-reply.controller';
import { InstagramContentModule } from '../channels/instagram/instagram-content.module';
import { ContentMediaModule } from '../content-media/content-media.module';
import { CustomerMediaModule } from '../customer-media/customer-media.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AgentModule } from '../agent/agent.module';
import { LeadsModule } from '../leads/leads.module';
import { OrdersModule } from '../orders/orders.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TeamQuestionsModule } from '../team-questions/team-questions.module';
import { ContactBackgroundsModule } from '../contact-backgrounds/contact-backgrounds.module';
import { TurnRunner } from './turn-runner.service';
import { LeadCardsService } from './lead-cards.service';
import { HistoryBuilder } from './history.builder';
import { MediaContextResolver } from './media-context.resolver';
import { ReplyDraftsModule } from '../reply-drafts/reply-drafts.module';
import { FollowUpsModule } from '../follow-ups/follow-ups.module';
import { EngagementService } from './engagement/engagement.service';
import { EngagementScreen } from './engagement/engagement-screen';
import { EngagementController } from './engagement/engagement.controller';
import { NeverAnswerList } from './engagement/never-answer-list';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Conversation,
      Customer,
      Message,
      ConversationState,
      ConversationTrace,
      StoreConfig,
    ]),
    InstagramContentModule,
    ContentMediaModule,
    CustomerMediaModule,
    SubscriptionsModule,
    AgentModule,
    LeadsModule,
    OrdersModule,
    NotificationsModule,
    TeamQuestionsModule,
    ContactBackgroundsModule,
    ReplyDraftsModule,
    FollowUpsModule,
  ],
  controllers: [ConversationsController, ConversationReplyController, EngagementController],
  providers: [
    ConversationsService,
    ConversationTracesService,
    TurnRunner,
    LeadCardsService,
    HistoryBuilder,
    MediaContextResolver,
    EngagementService,
    EngagementScreen,
    NeverAnswerList,
  ],
  exports: [ConversationsService, ConversationTracesService, TurnRunner, EngagementService],
})
export class ConversationsModule {}
