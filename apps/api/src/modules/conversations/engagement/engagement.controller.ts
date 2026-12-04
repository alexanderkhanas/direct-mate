import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../../common/decorators/current-user.decorator';
import { EngagementService } from './engagement.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The agency's «Кому AI-агент не відповідає» lists (admin Settings, stage 3a): contacts the team muted or told the
 * agent to answer, and the undo. Always the signed-in user's store: another store's contact is a 404.
 */
@ApiTags('engagement')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Controller('engagement')
export class EngagementController {
  constructor(private readonly engagement: EngagementService) {}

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
