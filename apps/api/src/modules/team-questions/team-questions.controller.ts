import { Controller, Delete, Get, HttpCode, NotFoundException, Param, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { TeamQuestionsService } from './team-questions.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the agency agent keeps from its team's answers about one lead (stage 3c): the list and a delete. The store-wide
 * answers are numbered lines in the agency's notes, edited there. Always the signed-in user's store: another store's
 * fact is a 404.
 */
@ApiTags('team-facts')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Controller('team-facts')
export class TeamQuestionsController {
  constructor(private readonly team: TeamQuestionsService) {}

  /** The leads' kept facts, newest first; at most 500. */
  @Get()
  list(@CurrentUser() user: JwtPayload) {
    return this.team.facts(user.tenantId);
  }

  /** The agent stops using a lead's fact (it stays in the history of numbers, so «№7» never means another one). */
  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: JwtPayload, @Param('id') id: string): Promise<void> {
    if (!UUID.test(id) || !(await this.team.removeFact(user.tenantId, id))) throw new NotFoundException('Fact not found');
  }
}
