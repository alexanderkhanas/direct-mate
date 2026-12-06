import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../../common/decorators/current-user.decorator';
import { EngagementService } from './engagement.service';
import { NeverAnswerList } from './never-answer-list';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The agency's «Кому AI-агент не відповідає» lists (admin Settings, stage 3a): contacts the team muted or told the
 * agent to answer, and the undo; and the never-answer list one name at a time («Історія Direct»). Always the signed-in
 * user's store: another store's contact is a 404.
 */
@ApiTags('engagement')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Controller('engagement')
export class EngagementController {
  constructor(
    private readonly engagement: EngagementService,
    private readonly neverAnswer: NeverAnswerList,
  ) {}

  /** «Не відповідати»: `{ username }` goes onto the never-answer list at once (no Save); the list as it now is. */
  @Post('never-answer')
  @HttpCode(200)
  addToNeverAnswer(@CurrentUser() user: JwtPayload, @Body() body: { username?: unknown }) {
    return this.neverAnswer.add(user.tenantId, body?.username);
  }

  /** «Прибрати»: the username off the never-answer list, however it was written there. */
  @Delete('never-answer/:username')
  removeFromNeverAnswer(@CurrentUser() user: JwtPayload, @Param('username') username: string) {
    return this.neverAnswer.remove(user.tenantId, username);
  }

  /** Contacts with a standing, newest first, at most 200; the owner's test chat left out. */
  @Get('contacts')
  contacts(@CurrentUser() user: JwtPayload) {
    return this.engagement.contacts(user.tenantId);
  }

  /** `{ standing: null }`: the undo. A mute from the never-answer list is lifted by taking the name off the list. */
  @Patch('contacts/:id')
  async update(@CurrentUser() user: JwtPayload, @Param('id') id: string, @Body() body: { standing?: unknown }) {
    if (body?.standing !== null) {
      throw new BadRequestException('Send { "standing": null } to let the rules decide for this contact again');
    }
    const result = UUID.test(id) ? await this.engagement.clearStanding(user.tenantId, id) : 'not_found';
    if (result === 'not_found') throw new NotFoundException('Contact not found');
    if (result === 'list') {
      throw new BadRequestException({
        message: 'This contact is on the never-answer list: take the name off the list to lift it',
        details: { reason: 'never_answer_list' },
      });
    }
    return { id, standing: null };
  }
}
