import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { AgentService, trailingCustomerText, trailingCustomerWords } from './agent.service';
import type { AgentHistoryEntry } from './agent.types';
import {
  buildShopAgent as buildAgent,
  call,
  JPEG,
  PHOTO_URL,
  READY_DRAFT,
  SETTINGS,
  text,
  USAGE,
} from './__fixtures__/shop-turn';

// The agent loop end to end, with a scripted model instead of a real one:
// what the model says comes from `doGenerate` results, everything else (tools,
// guards, retry, handoff) is the real code. The store, its catalog and the
// mocks are in `__fixtures__/shop-turn.ts`.

const run = (
  agent: AgentService,
  customer = 'Скільки коштує сорочка з льону? Чорна в L є?',
  before: AgentHistoryEntry[] = [],
) =>
  agent.runTurn({
    tenantId: 't1',
    conversationId: 'c1',
    customerId: 'u1',
    history: [...before, { role: 'customer', text: customer }],
    now: new Date('2026-11-04T10:00:00Z'),
  });

const PHOTO: AgentHistoryEntry = { role: 'customer', text: '(sent a photo)', images: [PHOTO_URL] };

/** The file parts the model received in the given call. */
const fileParts = (model: MockLanguageModelV4, call = 0) =>
  model.doGenerateCalls[call].prompt.flatMap((m) =>
    m.role === 'user' ? m.content.filter((p) => p.type === 'file') : [],
  );

describe('AgentService.runTurn', () => {
  it('sends a reply whose facts came from a tool this turn', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [call('get_product', { productRef: 'aaaaaaaa' }), text('Сорочка льон — 3300 грн, чорна в L є.')],
    });
    const result = await run(buildAgent(model));

    expect(result.reply).toBe('Сорочка льон — 3300 грн, чорна в L є.');
    expect(result.handoff).toBeNull();
    expect(result.attempts).toHaveLength(1);
    expect(result.steps.map((s) => s.toolCalls.map((c) => c.toolName))).toEqual([['get_product'], []]);
    expect(result.usage).toEqual({ inputTokens: 200, cachedInputTokens: 40, outputTokens: 20 });
  });

  it('retries once with the problem spelled out when the reply invents a price', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        text('Сорочка коштує 2900 грн.'),
        call('get_product', { productRef: 'aaaaaaaa' }),
        text('Сорочка льон коштує 3300 грн.'),
      ],
    });
    const result = await run(buildAgent(model));

    expect(result.reply).toBe('Сорочка льон коштує 3300 грн.');
    expect(result.attempts.map((a) => a.grounding.length)).toEqual([1, 0]);
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('2900 грн');
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('Your reply was not sent');
  });

  it('hands off with no text when the retry is still ungrounded', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [text('Коштує 2900 грн.'), text('Точно 2900 грн.')],
    });
    const result = await run(buildAgent(model));

    expect(result.reply).toBeNull();
    expect(result.effects).toEqual([]);
    expect(result.handoff).toEqual({ reason: 'ungrounded_reply', summaryForManager: null });
  });

  it('after a handoff, gives the model one step to write its reply, and passes on the summary for the manager', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        call('handoff', { reason: 'complaint_or_return', summaryForManager: 'Хоче повернути сорочку' }),
        text('Шкода, що так сталося. Менеджер оформить повернення.'),
      ],
    });
    const result = await run(buildAgent(model), 'Хочу повернути сорочку, вона брак');

    expect(result.handoff).toEqual({ reason: 'complaint_or_return', summaryForManager: 'Хоче повернути сорочку' });
    expect(result.reply).toBe('Шкода, що так сталося. Менеджер оформить повернення.');
    expect(model.doGenerateCalls).toHaveLength(2);
    // The handoff's result is what asks for the reply.
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('Now write your reply to the customer');
  });

  it('keeps what was found before the handoff: the photos go out with the reply', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        call('show_products', { items: [{ productRef: 'aaaaaaaa' }] }),
        call('handoff', { reason: 'customer_asked_for_human', summaryForManager: 'Просить менеджера' }),
        text('Ось фото сорочки. Передаю менеджеру.'),
      ],
    });
    const result = await run(buildAgent(model), 'Покажіть сорочку і покличте менеджера');

    expect(result.reply).toBe('Ось фото сорочки. Передаю менеджеру.');
    expect(result.effects.map((e) => e.type)).toEqual(['show_products']);
    expect(result.handoff?.reason).toBe('customer_asked_for_human');
  });

  it('ends at the handoff when the model wrote its reply with the call', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [
            { type: 'text' as const, text: 'Зараз покличу менеджера.' },
            { type: 'tool-call' as const, toolCallId: 'h', toolName: 'handoff', input: JSON.stringify({ reason: 'customer_asked_for_human', summaryForManager: 'Просить менеджера' }) },
          ],
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage: USAGE,
          warnings: [],
        },
      ],
    });
    const result = await run(buildAgent(model), 'Покличте менеджера');

    expect(result.reply).toBe('Зараз покличу менеджера.');
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('still hands off, with no reply, when the model writes nothing after the handoff', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [call('handoff', { reason: 'lost_context', summaryForManager: 'Незрозуміло, що потрібно' }), text('')],
    });
    const result = await run(buildAgent(model), 'ммм ну те саме');

    expect(result.handoff?.reason).toBe('lost_context');
    expect(result.reply).toBeNull();
  });

  it('sends a reply that still has a style slip after the retry, flagged', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [text('Вибачаюсь, уточніть розмір.'), text('Вибачаюсь, уточніть розмір 💛')],
    });
    const result = await run(buildAgent(model), 'Хочу сорочку');

    expect(result.reply).toBe('Вибачаюсь, уточніть розмір 💛');
    expect(result.handoff).toBeNull();
    expect(result.attempts[1].style.map((s) => s.rule)).toEqual(['vybachaius', 'store_disallowed']);
  });

  it('stages place_order only from a complete draft, for the caller to carry out', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [call('place_order', {}), text('Готово, замовлення оформлено на 3300 грн.')],
    });
    const result = await run(buildAgent(model, { draft: READY_DRAFT }), 'Так, оформлюйте');

    expect(result.effects).toEqual([{ type: 'place_order', checkoutSessionId: 'session-1' }]);
    expect(result.reply).toBe('Готово, замовлення оформлено на 3300 грн.');
  });

  it("sends the customer's photo to the model as an image on the message it came with", async () => {
    const model = new MockLanguageModelV4({ doGenerate: [text('Так, є.')] });
    const result = await run(buildAgent(model, { photos: { [PHOTO_URL]: JPEG } }), 'Є така в L?', [PHOTO]);

    expect(result.reply).toBe('Так, є.');
    expect(fileParts(model)).toEqual([expect.objectContaining({ mediaType: 'image/jpeg' })]);
    expect(result.images).toEqual({ inContext: 1, unavailable: 0, rejected: false });
  });

  it('tells the model when a photo can no longer be opened', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [text('Надішліть, будь ласка, фото ще раз.')] });
    const result = await run(buildAgent(model), 'Є така в L?', [PHOTO]);

    expect(fileParts(model)).toEqual([]);
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toContain("couldn't be opened");
    expect(result.images).toEqual({ inContext: 0, unavailable: 1, rejected: false });
  });

  it('re-runs the attempt without photos when the provider refuses them, instead of handing off', async () => {
    let calls = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (calls++ === 0) {
          throw new APICallError({
            message: 'Invalid image',
            url: 'https://api.openai.com/v1/responses',
            requestBodyValues: {},
            statusCode: 400,
            isRetryable: false,
          });
        }
        return text('Не вдалося відкрити фото, надішліть його ще раз, будь ласка.');
      },
    });
    const result = await run(buildAgent(model, { photos: { [PHOTO_URL]: JPEG } }), 'Є така в L?', [PHOTO]);

    expect(result.handoff).toBeNull();
    expect(result.reply).toContain('надішліть');
    expect(fileParts(model, 1)).toEqual([]);
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain("couldn't be opened");
    expect(result.images).toEqual({ inContext: 0, unavailable: 1, rejected: true });
  });

  it('retries a reply moderation flags, and hands off if the retry is flagged too', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [text('Ви ідіот.'), text('Ви ідіот, кажу ж.')] });
    const result = await run(buildAgent(model, { flagged: 'ідіот' }), 'Ти тупий бот');

    expect(result.attempts.map((a) => a.grounding.map((g) => g.kind))).toEqual([['unsafe'], ['unsafe']]);
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('flagged as inappropriate');
    expect(result.reply).toBeNull();
    expect(result.handoff?.reason).toBe('ungrounded_reply');
  });

  it("never answers with another profile's agent when this build can't run the store's profile", async () => {
    const loads: string[] = [];
    const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю!')] });
    const result = await run(
      buildAgent(model, { settings: { ...SETTINGS, profile: 'florist' }, onLoad: (what) => loads.push(what) }),
    );

    expect(result.handoff).toEqual({ reason: 'agent_error', summaryForManager: null });
    expect(result.reply).toBeNull();
    expect(result.error).toContain('"florist"');
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(loads).toEqual([]);

    // The same store as a shop does load the shop's catalog and draft, so the empty list above means something.
    await run(buildAgent(new MockLanguageModelV4({ doGenerate: [text('Вітаю!')] }), { onLoad: (what) => loads.push(what) }));
    expect(loads.sort()).toEqual(['catalog_index', 'draft']);
  });

  it('turns a model error into a handoff instead of throwing', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('rate limited');
      },
    });
    const result = await run(buildAgent(model));

    expect(result.handoff).toEqual({ reason: 'agent_error', summaryForManager: null });
    expect(result.error).toContain('rate limited');
  });
});

describe('trailingCustomerText', () => {
  it('joins the messages the customer sent since the last reply', () => {
    expect(
      trailingCustomerText([
        { role: 'customer', text: 'привіт' },
        { role: 'bot', text: 'Вітаю!' },
        { role: 'customer', text: 'а чорна є?' },
        { role: 'note', text: '— через 5 годин —' },
        { role: 'customer', text: 'на 182' },
      ]),
    ).toBe('а чорна є?\nна 182');
  });

  it('keeps the attachment labels, so a photo-only or share-only message still reads as something', () => {
    expect(
      trailingCustomerText([
        { role: 'bot', text: 'Вітаю!' },
        { role: 'customer', text: '(shared a post, shown in the image)', said: '' },
      ]),
    ).toBe('(shared a post, shown in the image)');
  });
});

describe('trailingCustomerWords', () => {
  const history = [
    { role: 'bot' as const, text: 'Вітаю!' },
    {
      role: 'customer' as const,
      text: "(replied to the shop's story, a picture; caption: «Сукня Мілана — 1990 грн») а є в M?",
      said: 'а є в M?',
    },
    { role: 'customer' as const, text: 'на 182' },
  ];

  it("takes only what the customer typed, so a price in a post's caption can't pass the grounding check as theirs", () => {
    expect(trailingCustomerWords(history)).toBe('а є в M?\nна 182');
    expect(trailingCustomerText(history)).toContain('1990 грн');
  });
});
