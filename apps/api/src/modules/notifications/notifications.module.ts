import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { TelegramConnectToken } from './entities/telegram-connect-token.entity';
import { StoreConfig } from '../engine/entities/store-config.entity';
import { TelegramController } from './telegram.controller';
import { TelegramService } from './telegram.service';
import { TeamDeliveryAlerts } from './team-delivery-alerts.service';
import { HandoffNoticesService } from './handoff-notices.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([TelegramConnectToken, StoreConfig]),
    ConfigModule,
  ],
  controllers: [TelegramController],
  providers: [TelegramService, TeamDeliveryAlerts, HandoffNoticesService],
  exports: [TelegramService, TeamDeliveryAlerts, HandoffNoticesService],
})
export class NotificationsModule {}
