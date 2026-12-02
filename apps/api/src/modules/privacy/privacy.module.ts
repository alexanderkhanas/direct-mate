import { Module } from '@nestjs/common';
import { PersonalDataScrubService } from './personal-data-scrub.service';

/** Customers' personal data in what stores keep: the nightly scrub for the stores that switched it on. */
@Module({
  providers: [PersonalDataScrubService],
})
export class PrivacyModule {}
