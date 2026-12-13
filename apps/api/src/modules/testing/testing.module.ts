import { Module } from '@nestjs/common';
import { TestingController } from './testing.controller';
import { SimulatorService } from './simulator.service';
import { ConversationsModule } from '../conversations/conversations.module';
import { OrdersModule } from '../orders/orders.module';
import { AgentModule } from '../agent/agent.module';
import { CustomerMediaModule } from '../customer-media/customer-media.module';
import { LeadsModule } from '../leads/leads.module';
import { TeamQuestionsModule } from '../team-questions/team-questions.module';
import { ReplyDraftsModule } from '../reply-drafts/reply-drafts.module';
import { FollowUpsModule } from '../follow-ups/follow-ups.module';
import { ScenarioRunner } from './scenario-runner.service';

@Module({
  imports: [
    ConversationsModule,
    OrdersModule,
    AgentModule,
    CustomerMediaModule,
    LeadsModule,
    TeamQuestionsModule,
    ReplyDraftsModule,
    FollowUpsModule,
  ],
  controllers: [TestingController],
  providers: [SimulatorService, ScenarioRunner],
  exports: [ScenarioRunner],
})
export class TestingModule {}
