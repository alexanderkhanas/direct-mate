import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LeadBrief } from './entities/lead-brief.entity';
import { LeadBriefService } from './lead-brief.service';

/** Lead briefs: what the agency agent collects about a contact and hands to the team (docs/agency-agent). */
@Module({
  imports: [TypeOrmModule.forFeature([LeadBrief])],
  providers: [LeadBriefService],
  exports: [LeadBriefService],
})
export class LeadsModule {}
