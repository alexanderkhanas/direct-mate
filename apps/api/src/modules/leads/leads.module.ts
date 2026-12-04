import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LeadBrief } from './entities/lead-brief.entity';
import { LeadBriefService } from './lead-brief.service';
import { LeadListService } from './lead-list.service';
import { LeadsController } from './leads.controller';

/** Lead briefs: what the agency agent collects about a contact and hands to the team (docs/agency-agent). */
@Module({
  imports: [TypeOrmModule.forFeature([LeadBrief])],
  controllers: [LeadsController],
  providers: [LeadBriefService, LeadListService],
  exports: [LeadBriefService],
})
export class LeadsModule {}
