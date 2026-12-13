import { Module } from '@nestjs/common';
import { FollowUpsService } from './follow-ups.service';

/**
 * A reminder to a lead who stopped answering the agent (docs/agency-agent, stage 7). Used by the turn runner (the
 * reminder turn and how it ended), the Instagram channel (the contact or a manager writing first) and the simulator.
 * Imports nothing but the database, so any of them can import it.
 */
@Module({
  providers: [FollowUpsService],
  exports: [FollowUpsService],
})
export class FollowUpsModule {}
