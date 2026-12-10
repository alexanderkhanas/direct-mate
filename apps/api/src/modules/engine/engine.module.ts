import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StoreConfig } from './entities/store-config.entity';
import { StoreConfigController } from './store-config.controller';
import { StoreConfigService } from './store-config.service';
import { OnboardingModule } from '../onboarding/onboarding.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { ReplyDraftsModule } from '../reply-drafts/reply-drafts.module';

@Module({
  imports: [TypeOrmModule.forFeature([StoreConfig]), OnboardingModule, NotificationsModule, SubscriptionsModule, ReplyDraftsModule],
  controllers: [StoreConfigController],
  providers: [StoreConfigService],
  exports: [StoreConfigService],
})
export class EngineModule {}
