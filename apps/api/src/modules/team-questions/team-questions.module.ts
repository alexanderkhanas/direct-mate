import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { TeamFact } from './entities/team-fact.entity';
import { TeamNotice } from './entities/team-notice.entity';
import { TeamQuestion } from './entities/team-question.entity';
import { TeamMessageReader } from './team-message-reader';
import { TeamQuestionsController } from './team-questions.controller';
import { TeamQuestionsService } from './team-questions.service';

/**
 * The agency agent asks its team (docs/agency-agent, stage 3c): the questions, the team's «/answer …» in Telegram,
 * and the facts kept from the answers; since stage 3e also the one-way messages about current clients (`tell_team`).
 * Used by the agent (the tools and what a turn knows), the turn runner (the commits and the relay), the Instagram
 * channel (a manager closes a question) and the simulator.
 */
@Module({
  imports: [TypeOrmModule.forFeature([TeamQuestion, TeamFact, TeamNotice]), NotificationsModule],
  controllers: [TeamQuestionsController],
  providers: [TeamQuestionsService, TeamMessageReader],
  exports: [TeamQuestionsService],
})
export class TeamQuestionsModule {}
