import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { PersonalDataScrubber } from './personal-data-scrubber';

/**
 * Runs the personal-data scrub (`PersonalDataScrubber`) every night at 03:30
 * for the stores that switched it on. Off with
 * PERSONAL_DATA_SCRUB_WORKER_ENABLED=false (the CLI scripts do that);
 * `npm run pd:scrub` runs it by hand, `--dry` to count first.
 */
@Injectable()
export class PersonalDataScrubService {
  private readonly logger = new Logger(PersonalDataScrubService.name);
  private readonly scrubber: PersonalDataScrubber;
  private running = false;

  constructor(
    dataSource: DataSource,
    private readonly config: ConfigService,
  ) {
    this.scrubber = new PersonalDataScrubber(dataSource, this.logger);
  }

  @Cron('30 3 * * *')
  async nightly(): Promise<void> {
    if (!this.config.get<boolean>('privacy.scrubWorkerEnabled')) return;
    if (this.running) return;
    this.running = true;
    try {
      await this.scrubber.run();
    } catch (err) {
      this.logger.error(`Personal data scrub failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
