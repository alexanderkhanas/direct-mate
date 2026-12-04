import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { LeadListService } from './lead-list.service';

@ApiTags('leads')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Controller('leads')
export class LeadsController {
  constructor(private readonly leads: LeadListService) {}

  /** The store's lead briefs, newest first: the admin's Leads page (agency stores). */
  @Get()
  @ApiQuery({ name: 'status', required: false, enum: ['collecting', 'submitted', 'expired'] })
  @ApiQuery({ name: 'kind', required: false, enum: ['client', 'job_seeker', 'vendor'] })
  @ApiQuery({ name: 'includeTest', required: false, type: Boolean })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  list(
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: string,
    @Query('kind') kind?: string,
    @Query('includeTest') includeTest?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.leads.list(user.tenantId, { status, kind, includeTest, page, limit });
  }
}
