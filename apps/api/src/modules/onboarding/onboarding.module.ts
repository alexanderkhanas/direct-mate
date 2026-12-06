import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module';
import { CustomerMediaModule } from '../customer-media/customer-media.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TestingModule } from '../testing/testing.module';
import { AgentModule } from '../agent/agent.module';
import { TeamQuestionsModule } from '../team-questions/team-questions.module';
import { ContactBackgroundsModule } from '../contact-backgrounds/contact-backgrounds.module';
import { CryptoService } from '../../common/crypto.service';
import { GraphHistoryClient } from './history/graph-history.client';
import { HistoryImportService } from './history/history-import.service';
import { DirectPermissionsService } from './direct-permissions.service';
import { NotesDrafterService } from './notes-drafter.service';
import { OnboardingController } from './onboarding.controller';
import { OnboardingReadiness } from './onboarding-readiness.service';
import { OnboardingService } from './onboarding.service';
import { TestChatService } from './test-chat.service';

@Module({
  imports: [
    ConversationsModule,
    CustomerMediaModule,
    NotificationsModule,
    TestingModule,
    AgentModule,
    TeamQuestionsModule,
    ContactBackgroundsModule,
  ],
  controllers: [OnboardingController],
  providers: [
    OnboardingReadiness,
    OnboardingService,
    TestChatService,
    NotesDrafterService,
    CryptoService,
    GraphHistoryClient,
    HistoryImportService,
    DirectPermissionsService,
  ],
  exports: [OnboardingReadiness, OnboardingService, NotesDrafterService, TestChatService, HistoryImportService, DirectPermissionsService],
})
export class OnboardingModule {}
