import type { LanguageModel } from 'ai';
import { CheckoutSessionStatus } from '@direct-mate/shared';
import { AgentService } from '../agent.service';
import type { AgentProduct } from '../catalog/catalog-reader.service';
import type { ResolvedModel } from '../model.factory';
import { AgencyProfile } from '../profiles/agency/agency.profile';
import { AgentProfileRegistry } from '../profiles/profile-registry';
import { ShopProfile } from '../profiles/shop.profile';
import type { AgentStoreSettings } from '../store-settings.service';
import type { LoadedImage } from '../../customer-media/customer-media.service';
import type { OrderDraftView } from '../../orders/order-draft.service';

/**
 * A shop agent turn with everything but the model mocked: the store, its one-product catalog, the order draft,
 * customer photos and moderation. Shared by `agent.service.spec.ts` and `shop-agent.pins.spec.ts`.
 *
 * This file is the only test wiring that may change when the agent core's construction changes; the pins import
 * nothing else whose path or signature such a change moves, so they stay byte-identical. No jest globals: nest
 * build compiles `__fixtures__`.
 */

/** The shop's correction text, re-exported for the pins (see above). */
export { correctionMessage } from '../prompt/correction-message';

export const USAGE = {
  inputTokens: { total: 100, noCache: 80, cacheRead: 20, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

/** A model step that writes text. */
export const text = (t: string) => ({
  content: [{ type: 'text' as const, text: t }],
  finishReason: { unified: 'stop' as const, raw: undefined },
  usage: USAGE,
  warnings: [],
});

/** A model step that calls one tool. */
export const call = (toolName: string, input: unknown, id = toolName) => ({
  content: [{ type: 'tool-call' as const, toolCallId: id, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage: USAGE,
  warnings: [],
});

export const SHIRT: AgentProduct = {
  id: 'aaaaaaaa-0000-0000-0000-000000000001',
  ref: 'aaaaaaaa',
  title: 'Сорочка льон',
  category: 'Сорочки',
  brand: null,
  material: 'льон',
  gender: null,
  season: null,
  modelName: null,
  description: null,
  imageUrl: 'https://cdn/shirt.jpg',
  attributes: {},
  variants: [
    { id: 'v1', color: 'Чорний', size: 'L', price: 3300, regularPrice: null, currency: 'UAH', available: 2, imageUrl: null },
  ],
};

export const SETTINGS: AgentStoreSettings = {
  profile: 'shop',
  tenantName: 'Alta Men',
  timezone: 'Europe/Kyiv',
  knowledgeDoc: 'Відправка 1–3 дні.',
  brandTone: null,
  managerExamples: [],
  businessHours: [],
  welcomeLine: null,
  disallowedPhrases: ['💛'],
  checkoutFields: ['fullName', 'phone'],
  paymentDetails: 'IBAN UA00',
  handoffAnnounce: null,
  sizeChart: null,
  sizing: { advice: 'recommend', askMeasurementsFirst: false, managerCheck: true },
  conversationIdleHours: 24,
  agencyConfig: null,
  modelOverride: null,
  operatingMode: 'active',
  directRead: true,
  directReply: true,
};

export const CATALOG_INDEX = {
  text: 'aaaaaaaa · Сорочка льон · 3300 грн · Чорний',
  overview: '- Сорочки: 1 товар, 3300 грн',
  titles: ['Сорочка льон'],
};

export const READY_DRAFT: OrderDraftView = {
  sessionId: 'session-1',
  status: CheckoutSessionStatus.ReadyForDraftOrder,
  items: [{ variantId: 'v1', productId: SHIRT.id, title: 'Сорочка льон', color: 'Чорний', size: 'L', qty: 1, unitPrice: 3300, currency: 'UAH' }],
  customer: { fullName: 'Іван Петренко', phone: '+380671234567', city: null, branch: null, paymentMethod: null, comment: null },
  total: 3300,
  currency: 'UAH',
  missingFields: [],
  complete: true,
  placedOrderId: null,
  paymentDetailsSentAt: null,
};

export const COLLECTING_DRAFT: OrderDraftView = {
  ...READY_DRAFT,
  sessionId: 'session-2',
  status: CheckoutSessionStatus.CollectingCustomerInfo,
  customer: { fullName: 'Іван Петренко', phone: null, city: null, branch: null, paymentMethod: null, comment: null },
  missingFields: ['phone', 'city', 'novaPoshtaBranch', 'paymentMethod'],
  complete: false,
};

export const PLACED_DRAFT: OrderDraftView = {
  ...READY_DRAFT,
  sessionId: 'session-3',
  status: CheckoutSessionStatus.DraftCreated,
  placedOrderId: 'order-1',
};

export const PHOTO_URL = '/uploads/customer-media/t1/p1.jpg';
export const JPEG: LoadedImage = { data: new Uint8Array([0xff, 0xd8, 0xff]), mediaType: 'image/jpeg' };

export interface ShopAgentOptions {
  settings?: AgentStoreSettings;
  draft?: OrderDraftView | null;
  /** Our copies of customer photos by URL; a missing or null one can't be opened. */
  photos?: Record<string, LoadedImage | null>;
  /** Moderation flags any reply containing this. */
  flagged?: string;
  /** Config values on top of the step cap (6) and timeout. */
  config?: Record<string, unknown>;
  providerOptions?: ResolvedModel['providerOptions'];
  temperature?: number;
  /** Told about every read of the shop's own data, so a test can tell it was never loaded. */
  onLoad?: (what: 'catalog_index' | 'draft') => void;
}

export function buildShopAgent(model: LanguageModel, opts: ShopAgentOptions = {}): AgentService {
  const values = { 'agent.maxSteps': 6, 'agent.timeoutMs': 10_000, ...opts.config };
  const config = { get: (key: string) => (values as Record<string, unknown>)[key] } as never;
  const settings = opts.settings ?? SETTINGS;
  const shop = new ShopProfile(
    config,
    {
      get: async () => {
        opts.onLoad?.('catalog_index');
        return CATALOG_INDEX;
      },
    } as never,
    {
      resolveProductRef: async (_t: string, ref: string) =>
        ref === 'aaaaaaaa' ? { id: SHIRT.id } : { error: `No product with ref "${ref}" in this store.` },
      loadProducts: async () => [SHIRT],
      loadPhotos: async () => new Map([[SHIRT.id, [{ url: '/uploads/shirt.jpg', color: null }]]]),
    } as never,
    { search: async () => ({ ids: [SHIRT.id], total: 1 }) } as never,
    { resolveForContext: async () => null, listForTenant: async () => [], publicUrl: (p: string) => p } as never,
    {
      getCurrentDraft: async () => {
        opts.onLoad?.('draft');
        return opts.draft ?? null;
      },
      update: async () => {
        throw new Error('update_order_draft is not scripted in these tests');
      },
    } as never,
  );
  return new AgentService(
    config,
    {
      resolve: () => ({
        model,
        modelId: 'mock-model',
        provider: 'openai',
        source: 'env',
        providerOptions: opts.providerOptions ?? {},
        ...(opts.temperature != null && { temperature: opts.temperature }),
      }),
    } as never,
    { load: async () => settings } as never,
    { load: async (url: string) => opts.photos?.[url] ?? null } as never,
    { flaggedCategories: async (t: string) => (opts.flagged && t.includes(opts.flagged) ? ['harassment'] : []) } as never,
    // A shop store never reaches the agency profile; it is here because the registry holds every profile.
    new AgentProfileRegistry(shop, new AgencyProfile({} as never, {} as never)),
  );
}
