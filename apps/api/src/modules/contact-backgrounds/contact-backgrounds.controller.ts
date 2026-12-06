import { Controller, Delete, Get, HttpCode, NotFoundException, Param, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { ContactBackgroundsService } from './contact-backgrounds.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the agency agent knows of the conversations in the Direct before it joined (stage 5a), for Settings →
 * Контакти: the list with its counts, and «Забути». Always the signed-in user's store: another store's row is a 404.
 */
@ApiTags('contact-backgrounds')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Controller('contact-backgrounds')
export class ContactBackgroundsController {
  constructor(private readonly backgrounds: ContactBackgroundsService) {}

  /** The rows, newest conversation first (at most 500), and counts by kind. */
  @Get()
  list(@CurrentUser() user: JwtPayload) {
    return this.backgrounds.list(user.tenantId);
  }

  /** «Забути»: the text goes, the agent is told nothing about the contact, and no read fills it again. */
  @Delete(':id')
  @HttpCode(204)
  async forget(@CurrentUser() user: JwtPayload, @Param('id') id: string): Promise<void> {
    if (!UUID.test(id) || !(await this.backgrounds.forget(user.tenantId, id))) throw new NotFoundException('Not found');
  }
}
