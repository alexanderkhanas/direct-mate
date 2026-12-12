import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AvailabilityModule } from '../availability/availability.module';
import { CustomerMediaModule } from '../customer-media/customer-media.module';
import { LeadsModule } from '../leads/leads.module';
import { OrdersModule } from '../orders/orders.module';
import { SizeChartsModule } from '../size-charts/size-charts.module';
import { TeamQuestionsModule } from '../team-questions/team-questions.module';
import { ContactBackgroundsModule } from '../contact-backgrounds/contact-backgrounds.module';
import { StoreConfig } from '../engine/entities/store-config.entity';
import { TenantSettings } from '../tenants/entities/tenant-settings.entity';
import { Tenant } from '../tenants/entities/tenant.entity';
import { ManagerExample } from '../settings/entities/manager-example.entity';
import { AgentService } from './agent.service';
import { ReplyModeration } from './guards/reply-moderation.service';
import { AgentModelFactory } from './model.factory';
import { AgencyProfile } from './profiles/agency/agency.profile';
import { AiQuestionCheck } from './profiles/agency/ai-question';
import { AgentProfileRegistry } from './profiles/profile-registry';
import { ShopProfile } from './profiles/shop.profile';
import { AgentStoreSettingsService } from './store-settings.service';
import { CatalogReader } from './catalog/catalog-reader.service';
import { CatalogIndexService } from './catalog/catalog-index.service';
import { CATALOG_SEARCH, RankedCatalogSearch } from './catalog/catalog-search';

/**
 * The v2 tool-calling agent (docs/v2-agent). Callers use `AgentService.runTurn`
 * and carry out the returned effects themselves. What the agent is (prompt,
 * tools, guards) comes from the store's profile (`profiles/`): the shop's or
 * the agency's.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([StoreConfig, TenantSettings, Tenant, ManagerExample]),
    AvailabilityModule,
    CustomerMediaModule,
    LeadsModule,
    OrdersModule,
    SizeChartsModule,
    TeamQuestionsModule,
    ContactBackgroundsModule,
  ],
  providers: [
    AgentService,
    AgentProfileRegistry,
    ShopProfile,
    AgencyProfile,
    AiQuestionCheck,
    ReplyModeration,
    AgentModelFactory,
    AgentStoreSettingsService,
    CatalogReader,
    CatalogIndexService,
    { provide: CATALOG_SEARCH, useClass: RankedCatalogSearch },
  ],
  exports: [AgentService, AgentStoreSettingsService, CatalogIndexService, AgentModelFactory],
})
export class AgentModule {}
