import { InjectionToken } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CustomerMediaService } from '../../customer-media/customer-media.service';
import { OrderDraftService } from '../../orders/order-draft.service';
import { SizeChartsService } from '../../size-charts/size-charts.service';
import { LeadBriefService } from '../../leads/lead-brief.service';
import { TeamQuestionsService } from '../../team-questions/team-questions.service';
import { ContactBackgroundsService } from '../../contact-backgrounds/contact-backgrounds.service';
import { AgentService } from '../agent.service';
import { CatalogIndexService } from '../catalog/catalog-index.service';
import { CatalogReader } from '../catalog/catalog-reader.service';
import { CATALOG_SEARCH } from '../catalog/catalog-search';
import { ReplyModeration } from '../guards/reply-moderation.service';
import { AgentModelFactory } from '../model.factory';
import { AgentStoreSettingsService } from '../store-settings.service';
import { AgencyProfile } from './agency/agency.profile';
import { AiQuestionCheck } from './agency/ai-question';
import { AgentProfileRegistry } from './profile-registry';
import { ShopProfile } from './shop.profile';

// Nest builds the agent and its profiles from constructor metadata. The other specs construct them by hand, so a
// missing @Inject (CATALOG_SEARCH is a symbol token) would only show when the API boots; here it fails a test.
describe('agent profile wiring', () => {
  it('resolves AgentService, with the shop and agency profiles in the registry', async () => {
    const leaves: InjectionToken[] = [
      ConfigService,
      AgentModelFactory,
      AgentStoreSettingsService,
      CustomerMediaService,
      ReplyModeration,
      CatalogIndexService,
      CatalogReader,
      CATALOG_SEARCH,
      SizeChartsService,
      OrderDraftService,
      LeadBriefService,
      TeamQuestionsService,
      ContactBackgroundsService,
      AiQuestionCheck,
    ];
    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentService,
        AgentProfileRegistry,
        ShopProfile,
        AgencyProfile,
        ...leaves.map((provide) => ({ provide, useValue: {} })),
      ],
    }).compile();

    expect(moduleRef.get(AgentService)).toBeInstanceOf(AgentService);
    expect(moduleRef.get(AgentProfileRegistry).get('shop')).toBe(moduleRef.get(ShopProfile));
    expect(moduleRef.get(AgentProfileRegistry).get('agency')).toBe(moduleRef.get(AgencyProfile));
  });
});
