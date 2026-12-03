import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderDraftService } from '../../orders/order-draft.service';
import { SizeChartsService } from '../../size-charts/size-charts.service';
import type { AgentTurnInput } from '../agent.types';
import { CatalogReader } from '../catalog/catalog-reader.service';
import { CATALOG_SEARCH, CatalogSearch } from '../catalog/catalog-search';
import { CatalogIndex, CatalogIndexService, CatalogPromptMode } from '../catalog/catalog-index.service';
import { trailingCustomerWords } from '../customer-text';
import { checkGrounding } from '../guards/grounding.guard';
import { checkStyle } from '../guards/style.guard';
import { correctionMessage } from '../prompt/correction-message';
import { buildSystemPrompt } from '../prompt/system-prompt';
import { buildTurnContext } from '../prompt/turn-context';
import type { AgentStoreSettings } from '../store-settings.service';
import { AgentToolDeps, buildAgentTools, ToolScope } from '../tools';
import { draftForModel } from '../tools/order.tools';
import { collectEffects, collectTurnFacts } from '../turn-facts';
import type { AgentProfile, TurnPlan } from './agent-profile';

/**
 * The Instagram shop's agent: catalog, sizes, order draft, checkout. Its prompt, tools, guards and correction text
 * are `prompt/`, `tools/` and `guards/`, called unchanged; `shop-agent.pins.spec.ts` pins what the model receives.
 */
@Injectable()
export class ShopProfile implements AgentProfile {
  readonly id = 'shop';
  private readonly toolDeps: AgentToolDeps;

  constructor(
    private readonly config: ConfigService,
    private readonly catalogIndex: CatalogIndexService,
    catalog: CatalogReader,
    @Inject(CATALOG_SEARCH) search: CatalogSearch,
    sizeCharts: SizeChartsService,
    private readonly drafts: OrderDraftService,
  ) {
    this.toolDeps = { catalog, search, sizeCharts, drafts };
  }

  async prepare(input: AgentTurnInput, settings: AgentStoreSettings, scope: ToolScope): Promise<TurnPlan> {
    const [index, draft] = await Promise.all([
      this.catalogIndex.get(input.tenantId),
      this.drafts.getCurrentDraft(scope, settings.checkoutFields),
    ]);

    const customerText = trailingCustomerWords(input.history);
    // The draft in the turn context was read fresh from the DB, so its
    // prices count as facts alongside this turn's tool results.
    const draftFacts = draftForModel(draft);
    const placedBeforeTurn = draftFacts?.status === 'placed';

    return {
      instructions: buildSystemPrompt(settings, this.catalogFor(index, input.catalogPrompt)),
      tools: buildAgentTools(this.toolDeps, scope, settings),
      turnContext: buildTurnContext({
        now: input.now ?? new Date(),
        timezone: settings.timezone,
        draft,
        notes: input.notes ?? [],
      }),
      check: (text, steps) => {
        const facts = collectTurnFacts(steps, [draftFacts]);
        const placingNow = collectEffects(steps).effects.some((e) => e.type === 'place_order');
        const draftUpdated = steps.some((s) =>
          s.toolResults.some((r) => r.toolName === 'update_order_draft' && (r.output as { ok?: boolean })?.ok === true),
        );
        return {
          grounding: checkGrounding(text, facts, {
            customerText,
            knowledgeDoc: settings.knowledgeDoc,
            catalogTitles: index.titles,
            orderPlaced: placedBeforeTurn || placingNow,
            draftUpdated,
          }),
          style: checkStyle(text, { disallowedPhrases: settings.disallowedPhrases }),
        };
      },
      correction: correctionMessage,
    };
  }

  /** The catalog list, or only its overview: the turn's choice (simulator `--catalog-prompt`), else AGENT_CATALOG_PROMPT. */
  private catalogFor(index: CatalogIndex, turn?: CatalogPromptMode): { mode: CatalogPromptMode; text: string } {
    const mode = turn ?? (this.config.get<CatalogPromptMode>('agent.catalogPrompt') === 'overview' ? 'overview' : 'list');
    return { mode, text: mode === 'overview' ? index.overview : index.text };
  }
}
