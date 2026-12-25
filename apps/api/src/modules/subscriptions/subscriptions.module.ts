import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SubscriptionPlan } from './entities/subscription-plan.entity';
import { SubscriptionUsage } from './entities/subscription-usage.entity';
import { SubscriptionPlanConfig } from './entities/subscription-plan-config.entity';
import { BillingSubscription } from './entities/billing-subscription.entity';
import { BillingPayment } from './entities/billing-payment.entity';
import { BillingService } from './billing.service';
import { SubscriptionsService } from './subscriptions.service';
import { SubscriptionsController } from './subscriptions.controller';
import { MonoPaymentService } from './mono-payment.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([SubscriptionPlan, SubscriptionUsage, SubscriptionPlanConfig, BillingSubscription, BillingPayment]),
    NotificationsModule,
  ],
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService, BillingService, MonoPaymentService],
  exports: [SubscriptionsService, BillingService],
})
export class SubscriptionsModule {}
