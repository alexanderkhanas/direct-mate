import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoService } from '../../common/crypto.service';
import { GraphHistoryClient } from '../onboarding/history/graph-history.client';
import { ContactBackgroundsController } from './contact-backgrounds.controller';
import { ContactBackgroundsService } from './contact-backgrounds.service';
import { ContactBackground } from './entities/contact-background.entity';
import { FirstContactReader } from './first-contact-reader';
import { ThreadReader } from './thread-reader';

/**
 * What happened in an agency store's Direct before its agent joined (docs/agency-agent, stage 5a): the conclusions of
 * reading each earlier conversation, never the messages. Filled by the setup's history import (the batch) and by the
 * read on first contact; read by the engagement screen and the agent; reviewed by the owner in Settings. Imported by
 * the agent, conversations and onboarding modules, and imports none of them.
 */
@Module({
  imports: [TypeOrmModule.forFeature([ContactBackground])],
  controllers: [ContactBackgroundsController],
  providers: [ContactBackgroundsService, ThreadReader, FirstContactReader, GraphHistoryClient, CryptoService],
  exports: [ContactBackgroundsService, FirstContactReader],
})
export class ContactBackgroundsModule {}
