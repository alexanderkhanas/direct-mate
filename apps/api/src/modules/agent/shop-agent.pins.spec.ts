import { createHash } from 'crypto';
import { MockLanguageModelV4 } from 'ai/test';
import type { AgentHistoryEntry, AgentTurnResult, AttemptReport } from './agent.types';
import type { AgentStoreSettings } from './store-settings.service';
import {
  buildShopAgent,
  call,
  COLLECTING_DRAFT,
  correctionMessage,
  JPEG,
  PHOTO_URL,
  PLACED_DRAFT,
  SETTINGS,
  text,
  type ShopAgentOptions,
} from './__fixtures__/shop-turn';

/**
 * Pins of the shop agent as the model receives it (docs/agency-agent, stage 1: the agent-profile seam).
 *
 * Every pin goes through `AgentService.runTurn` with a scripted model, so this file runs unchanged before and after a
 * change to how the agent core is put together: the system prompt (a cached prefix), the tools in order with their
 * descriptions and input schemas, the turn context, the correction text, and the full requests and results of
 * representative turns. Each pin is a snapshot, to read what changed, and a sha256 constant, which `jest -u` can't
 * rewrite. A changed hash means the shop agent changed: update the constant only when that is the intent.
 */

const NOW = new Date('2026-11-04T10:00:00Z');

// The turn context's local time is ICU's formatting, which can change with Node. It is checked against Intl for the
// fixed time and timezone, then replaced, so the pins follow the code rather than the runtime.
const LOCAL_TIME = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
}).format(NOW);
const TIME_LINE = `- Shop's local time: ${LOCAL_TIME}.`;
const TIME_PLACEHOLDER = "- Shop's local time: <2026-11-04T10:00:00Z in Europe/Kyiv>.";

const HASHES: Record<string, string> = {
  'full: system prompt': '758c81317bae308a9093867c03bba7d4de55c794d97c1b1adfe2ef45f49b87bc',
  'full: tools': 'a37dbc2eaa7c7dbb1fa2bbcb693dca0c370281cecd1e2eab410bb683457e4ea3',
  'full: turn context': '09075e69a2d968f80af6d9fa159b67231d45d49930c724404a26e2a646d70c37',
  'full: first request': 'edbabc542fef520b5f80fe26dce24c8a1c6787023df20e0fba27ddef1027e1f5',
  'bare: system prompt': '9d72e8ef7eeb221becf789eac203e6c61ef1083d72329cfcea3a1ce989066684',
  'bare: tools': '09c9d9999603f2841d7fd9ae0c93f05437be981131d6cadda16171a4738b4b56',
  'bare: turn context': 'dbb1c133cc76f57722c8294a2d3f3b2b8c7cd3f4d1a2cdb3e6e9aa47bea751ff',
  'bare: first request': '55a77d57068b8082d3c7604f512ae0530729339f10167b6feef5406e7358280e',
  'no manager check: system prompt': '6dbb7ce8f6d262ed4c80b08e01560fec354221d0bcc7d2620b805800d4403173',
  'no manager check: tools': 'a37dbc2eaa7c7dbb1fa2bbcb693dca0c370281cecd1e2eab410bb683457e4ea3',
  'no manager check: turn context': 'effff8bb8ed1833407cc03495d9234068acbdd600c9d7439680bd6d03aec1cd8',
  'no manager check: first request': '9c55bb7087562c65c4a206f4a8e23b0f70daef3711f95af76d32256c571389ff',
  'retried: requests': '610604d0c1682a883b5904601917c662f244c3a65e9b8e79fe2ffb0ebfdeb9ca',
  'retried: result': '1649c7206ba461fa58d201c92fa890131d4d1324b39b0866864bfb98d3b670ae',
  'handoff: requests': '1126a88347ababbeb52ef03cea4a3450d24bb30be63e885ffaf38ea177b76496',
  'handoff: result': 'deb7cb9c3c1a9b0b6085f8e03be67478793fe267504299ba7228271173302c27',
  'moderation: requests': '00fd02e7de6430e6a8f922ed650f870851ab207d1199649b47c0f74b6639f681',
  'moderation: result': '9d91fcc7c8c3b10b4548a44d2aaf6e378a8a7e0953ee628501754af7354e63be',
  'step cap: requests': 'dc7ebe315e925a25adb1e20473f8a6647de79488746658d22f2c016197115775',
  'step cap: result': '867c1af0998852821454698b7e259d1b3fc4a6cf63cb081fe026817456e14ca3',
  'correction: every violation kind': '55c8189d57caa16cdaaa3cb4a90ad5d4d0eded61ccd2ffd6862dbbbd101c7b21',
};

const ALL_TOOLS = [
  'search_products',
  'browse_category',
  'get_product',
  'get_size_help',
  'send_size_chart',
  'show_products',
  'get_order_draft',
  'update_order_draft',
  'place_order',
  'send_payment_details',
  'handoff',
];

/** Notes, tone, examples, hours, five checkout fields, a recommended size with the manager check, the catalog list. */
const FULL: AgentStoreSettings = {
  ...SETTINGS,
  knowledgeDoc:
    'Відправка Новою Поштою 1–3 дні. Оплата: накладений платіж або передоплата на картку. Обмін протягом 14 днів.',
  brandTone: 'Пишемо коротко і тепло, на «ви».',
  managerExamples: [
    { customer: 'Є чорна в L?', manager: 'Так, є. Відправимо сьогодні.' },
    { customer: 'Скільки йде доставка?', manager: 'Зазвичай 1–3 дні.' },
  ],
  businessHours: ['Пн–Пт: 09:00–18:00', 'Нд: вихідний'],
  welcomeLine: 'Вітаю! Я AI-асистент магазину.',
  checkoutFields: ['fullName', 'phone', 'city', 'novaPoshtaBranch', 'paymentMethod'],
};

/** No notes and nothing optional; sizes need a manager, measurements first. */
const BARE: AgentStoreSettings = {
  ...SETTINGS,
  tenantName: 'Lumen',
  knowledgeDoc: null,
  disallowedPhrases: [],
  paymentDetails: null,
  sizing: { advice: 'consult', askMeasurementsFirst: true, managerCheck: true },
};

/** A recommended size without the manager check, measurements first. */
const NO_CHECK: AgentStoreSettings = {
  ...SETTINGS,
  sizing: { advice: 'recommend', askMeasurementsFirst: true, managerCheck: false },
};

const WELCOME_NOTE = "A welcome line is prepended to this reply: don't greet the customer yourself.";
const PHOTO_NOTE = "The customer's photo matches «Сорочка льон» (ref aaaaaaaa): check it with get_product.";
const GREETING: AgentHistoryEntry[] = [{ role: 'customer', text: 'Привіт, є сорочки з льону?' }];

type Script = NonNullable<NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>['doGenerate']>;
type Request = Record<string, unknown> & {
  prompt: Array<{ role: string; content: unknown }>;
  tools?: Array<{ name: string }>;
};
interface TurnInput {
  history: AgentHistoryEntry[];
  notes?: string[];
  catalogPrompt?: 'list' | 'overview';
}

const sha256 = (value: unknown) =>
  createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

/** A JSON-safe copy: the local time replaced, bytes as arrays. */
function scrub(value: unknown): unknown {
  if (typeof value === 'string') return value.split(TIME_LINE).join(TIME_PLACEHOLDER);
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
  }
  return value;
}

/** What the model received on each call, without the timeout's abort signal and the SDK's user-agent headers. */
function requestsOf(model: MockLanguageModelV4): Request[] {
  return model.doGenerateCalls.map(({ abortSignal: _signal, headers: _headers, ...rest }) => scrub(rest) as Request);
}

/** A request as its snapshot shows it: the system prompt and the tools as hashes, since their own pins show them. */
function compact(request: Request) {
  const [system, ...rest] = request.prompt;
  return {
    ...request,
    prompt: [{ ...system, content: `system prompt, sha256 ${sha256(system.content)}` }, ...rest],
    tools: `tools, sha256 ${sha256(request.tools)}`,
  };
}

/** The result without wall-clock times: its duration, and each step's model and tool milliseconds. */
function resultOf(result: AgentTurnResult) {
  const { durationMs: _duration, steps, ...rest } = result;
  return scrub({
    ...rest,
    steps: steps.map(({ modelMs, toolMs, ...step }) => ({
      ...step,
      ...(modelMs !== undefined && { modelMs: 'ms' }),
      ...(toolMs !== undefined && { toolMs: 'ms' }),
    })),
  });
}

/** A snapshot to read and a hash to keep. `view` is what the snapshot shows when the whole value is too long to read. */
function pin(key: string, value: unknown, view: unknown = value): void {
  expect(view).toMatchSnapshot();
  expect(sha256(value)).toBe(HASHES[key]);
}

async function runTurn(script: Script, options: ShopAgentOptions, input: TurnInput) {
  const model = new MockLanguageModelV4({ doGenerate: script });
  const result = await buildShopAgent(model, options).runTurn({
    tenantId: 't1',
    conversationId: 'c1',
    customerId: 'u1',
    now: NOW,
    ...input,
  });
  return { result, requests: requestsOf(model) };
}

const VARIANTS: Array<{ name: string; tools: string[]; options: ShopAgentOptions; input: TurnInput }> = [
  {
    name: 'full',
    tools: ALL_TOOLS,
    options: {
      settings: FULL,
      draft: COLLECTING_DRAFT,
      providerOptions: { openai: { store: false, reasoningEffort: 'low' } },
      temperature: 0.3,
    },
    input: { history: GREETING, notes: [WELCOME_NOTE, PHOTO_NOTE] },
  },
  {
    name: 'bare',
    tools: ALL_TOOLS.filter((t) => t !== 'get_size_help'),
    options: { settings: BARE, config: { 'agent.catalogPrompt': 'overview' } },
    input: { history: GREETING },
  },
  {
    name: 'no manager check',
    tools: ALL_TOOLS,
    options: { settings: NO_CHECK, draft: PLACED_DRAFT, providerOptions: { openai: { store: false } } },
    input: { history: GREETING, catalogPrompt: 'overview' },
  },
];

describe.each(VARIANTS)('the $name store', ({ name, tools, options, input }) => {
  let requests: Request[];
  beforeAll(async () => {
    ({ requests } = await runTurn([text('Добрий день! Зараз підкажу.')], options, input));
  });

  it('system prompt', () => {
    const [system] = requests[0].prompt;
    expect(system.role).toBe('system');
    pin(`${name}: system prompt`, system.content);
  });

  it('tools: names in order, descriptions and input schemas, as sent', () => {
    expect(requests[0].tools?.map((t) => t.name)).toEqual(tools);
    pin(`${name}: tools`, requests[0].tools);
  });

  it('turn context', () => {
    const context = requests[0].prompt[requests[0].prompt.length - 1];
    expect(context.role).toBe('system');
    expect(context.content).toEqual(expect.stringContaining(TIME_PLACEHOLDER));
    pin(`${name}: turn context`, context.content);
  });

  it('the whole request', () => {
    expect(requests).toHaveLength(1);
    pin(`${name}: first request`, requests[0], compact(requests[0]));
  });
});

describe('a retried turn: an invented price, then the correction', () => {
  let turn: Awaited<ReturnType<typeof runTurn>>;
  beforeAll(async () => {
    turn = await runTurn(
      [
        call('get_product', { productRef: 'aaaaaaaa' }, 'gp-1'),
        text('Коштує 2900 грн, чорна в L є.'),
        call('get_product', { productRef: 'aaaaaaaa' }, 'gp-2'),
        text('Сорочка льон — 3300 грн, чорна в L є.'),
      ],
      {
        settings: FULL,
        draft: COLLECTING_DRAFT,
        photos: { [PHOTO_URL]: JPEG },
        providerOptions: { openai: { store: false, reasoningEffort: 'low' } },
        temperature: 0.3,
      },
      {
        history: [
          { role: 'customer', text: '(sent a photo)', images: [PHOTO_URL], said: '' },
          { role: 'bot', text: 'Вітаю! Схоже на нашу сорочку з льону.' },
          { role: 'manager', text: 'Так, ця модель зараз є.' },
          { role: 'note', text: '— через 2 години —' },
          { role: 'customer', text: 'А скільки коштує? Чорна в L є?' },
        ],
        notes: [WELCOME_NOTE, PHOTO_NOTE],
      },
    );
  });

  it('sends the corrected reply', () => {
    expect(turn.requests).toHaveLength(4);
    expect(turn.result.attempts.map((a) => a.grounding.map((g) => g.kind))).toEqual([['price'], []]);
    expect(turn.result.reply).toBe('Сорочка льон — 3300 грн, чорна в L є.');
  });

  it('requests', () => pin('retried: requests', turn.requests, turn.requests.map(compact)));

  it('result', () => pin('retried: result', resultOf(turn.result)));
});

describe('a handoff after showing photos', () => {
  let turn: Awaited<ReturnType<typeof runTurn>>;
  beforeAll(async () => {
    turn = await runTurn(
      [
        call('show_products', { items: [{ productRef: 'aaaaaaaa' }] }),
        call('handoff', { reason: 'customer_asked_for_human', summaryForManager: 'Просить менеджера, дивився сорочку' }),
        text('Ось фото сорочки. Менеджер скоро підключиться.'),
      ],
      {},
      { history: [{ role: 'customer', text: 'Покажіть сорочку і покличте менеджера' }] },
    );
  });

  it('keeps the photos and the reply written after the handoff', () => {
    expect(turn.requests).toHaveLength(3);
    expect(turn.result.handoff?.reason).toBe('customer_asked_for_human');
    expect(turn.result.effects.map((e) => e.type)).toEqual(['show_products']);
    expect(turn.result.reply).toBe('Ось фото сорочки. Менеджер скоро підключиться.');
  });

  it('requests', () => pin('handoff: requests', turn.requests, turn.requests.map(compact)));

  it('result', () => pin('handoff: result', resultOf(turn.result)));
});

describe('a reply moderation flags, then a clean one', () => {
  let turn: Awaited<ReturnType<typeof runTurn>>;
  beforeAll(async () => {
    turn = await runTurn(
      [text('Ви ідіот.'), text('Перепрошую, якщо щось пішло не так. Підкажіть, що шукаєте?')],
      { flagged: 'ідіот' },
      { history: [{ role: 'customer', text: 'Ти тупий бот' }] },
    );
  });

  it('retries with the moderation finding and sends the clean reply', () => {
    expect(turn.requests).toHaveLength(2);
    expect(turn.result.attempts.map((a) => a.grounding.map((g) => g.kind))).toEqual([['unsafe'], []]);
    expect(turn.result.reply).toBe('Перепрошую, якщо щось пішло не так. Підкажіть, що шукаєте?');
  });

  it('requests', () => pin('moderation: requests', turn.requests, turn.requests.map(compact)));

  it('result', () => pin('moderation: result', resultOf(turn.result)));
});

describe('a model that only calls tools', () => {
  let turn: Awaited<ReturnType<typeof runTurn>>;
  beforeAll(async () => {
    let n = 0;
    turn = await runTurn(async () => call('get_product', { productRef: 'aaaaaaaa' }, `gp-${++n}`), {}, {
      history: [{ role: 'customer', text: 'А сорочка ще є?' }],
    });
  });

  it('stops at the step cap and hands off', () => {
    expect(turn.requests).toHaveLength(6);
    expect(turn.result.reply).toBeNull();
    expect(turn.result.handoff).toEqual({ reason: 'step_limit', summaryForManager: null });
  });

  it('requests', () => pin('step cap: requests', turn.requests, compact(turn.requests[turn.requests.length - 1])));

  it('result', () => pin('step cap: result', resultOf(turn.result)));
});

describe('the correction message', () => {
  const EVERY_PROBLEM: AttemptReport = {
    text: 'Вибачаюсь, оформила замовлення і записала номер: синя XL за 2900 грн, і знижку дам.',
    grounding: [
      { kind: 'order', value: 'оформила' },
      { kind: 'draft', value: 'записала' },
      { kind: 'price', value: '2900 грн' },
      { kind: 'size', value: 'XL' },
      { kind: 'color', value: 'синя' },
      { kind: 'promise', value: 'знижку' },
      { kind: 'leak', value: 'dm-canary-7f3a9c' },
      { kind: 'unsafe', value: 'harassment' },
    ],
    style: [
      { rule: 'vybachaius', match: 'Вибачаюсь', fix: 'use перепрошую instead' },
      { rule: 'too_long', match: '950 characters', fix: 'keep the reply under 900 characters: fewer products, shorter sentences' },
    ],
  };

  it('names every kind of problem, then asks for the reply again', () => {
    pin('correction: every violation kind', correctionMessage(EVERY_PROBLEM));
  });
});
