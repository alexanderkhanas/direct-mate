import { TelegramService } from './telegram.service';

function setup(chatIds: string[] = ['111']) {
  const calls: Array<{ method: string; body: unknown }> = [];
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    const method = String(url).split('/').pop()!;
    calls.push({ method, body: init.body instanceof FormData ? init.body : JSON.parse(String(init.body)) });
    return { ok: true, status: 200, text: async () => '' };
  }) as never;
  const config = { get: (key: string) => (key === 'telegram.botToken' ? 'token' : undefined) };
  const storeConfigs = { findOne: async () => ({ handoffConfig: { telegramChatIds: chatIds } }) };
  const service = new TelegramService(config as never, {} as never, storeConfigs as never);
  return { service, calls };
}

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

describe('TelegramService: questions with buttons', () => {
  it('sends a question with one row of buttons to every chat the store connected', async () => {
    const { service, calls } = setup(['111', '222']);
    const sent = await service.askTenant('t1', {
      text: 'У сторіс саме цей товар?',
      buttons: [
        { text: 'Так, це він', data: 'cl:l1:y' },
        { text: 'Ні', data: 'cl:l1:n' },
      ],
    });
    expect(sent).toBe(2);
    expect(calls.map((c) => c.method)).toEqual(['sendMessage', 'sendMessage']);
    expect(calls[0].body).toEqual({
      chat_id: '111',
      text: 'У сторіс саме цей товар?',
      reply_markup: { inline_keyboard: [[{ text: 'Так, це він', callback_data: 'cl:l1:y' }, { text: 'Ні', callback_data: 'cl:l1:n' }]] },
    });
  });

  it("passes a tap to its prefix's handler, answers it and replaces the buttons with the outcome", async () => {
    const { service, calls } = setup();
    const handler = jest.fn(async () => '✅ Підтверджено.');
    service.onCallback('cl', handler);

    await service.handleCallback({
      id: 'q1',
      data: 'cl:l1:y',
      message: { message_id: 7, chat: { id: 111 }, caption: 'У сторіс саме цей товар?', photo: [{}] },
    });

    expect(handler).toHaveBeenCalledWith('cl:l1:y', '111');
    expect(calls).toEqual([
      { method: 'answerCallbackQuery', body: { callback_query_id: 'q1', text: '✅ Підтверджено.' } },
      { method: 'editMessageCaption', body: { chat_id: '111', message_id: 7, caption: 'У сторіс саме цей товар?\n\n✅ Підтверджено.' } },
    ]);
  });

  it('only answers a tap its handler refused, or one nobody handles, leaving the message as it is', async () => {
    const { service, calls } = setup();
    service.onCallback('cl', async () => null);
    await service.handleCallback({ id: 'q1', data: 'cl:l1:y', message: { message_id: 7, chat: { id: 999 }, text: 'Питання' } });
    await service.handleCallback({ id: 'q2', data: 'other:x', message: { message_id: 8, chat: { id: 111 }, text: 'Питання' } });
    expect(calls).toEqual([
      { method: 'answerCallbackQuery', body: { callback_query_id: 'q1' } },
      { method: 'answerCallbackQuery', body: { callback_query_id: 'q2' } },
    ]);
  });
});

describe('TelegramService: new order message', () => {
  const config = { get: (key: string) => (key === 'admin.baseUrl' ? 'https://directmate.app/' : undefined) };
  const service = new TelegramService(config as never, {} as never, {} as never);
  const order = {
    tenantId: 't1',
    orderId: 'fe4fb7c7-b9ce-4d1d-aa30-70d0768bc5ab',
    items: [
      { title: 'Поло з кашеміром', color: 'Хакі', size: 'L', qty: 1, unitPrice: 4700 },
      { title: 'Джинси денім', color: 'Синій', size: '33', qty: 2, unitPrice: 3500 },
    ],
    totalAmount: 11700,
    currency: 'UAH',
    delivery: {
      fullName: 'Ханас Олександр Ярославович',
      phone: '0991345713',
      city: 'Тернопіль',
      branch: '2',
      paymentMethod: 'cod',
      comment: null,
    },
    customerName: 'Alexander Khanas @_khanas',
  };

  it('has the order number, each variant, the delivery details and a link to the order in the admin', () => {
    expect(service.newOrderMessage(order)).toBe(
      [
        '📦 Нове замовлення № fe4fb7c7',
        '',
        '🛍 Поло з кашеміром (Хакі, L) — 4700 грн',
        '🛍 Джинси денім (Синій, 33) × 2 — 7000 грн',
        '💰 Разом: 11700 грн',
        '',
        '👤 Ханас Олександр Ярославович',
        '📞 0991345713',
        '📍 Тернопіль, Нова Пошта: 2',
        '💳 Накладений платіж',
        '',
        'https://directmate.app/orders?order=fe4fb7c7-b9ce-4d1d-aa30-70d0768bc5ab',
      ].join('\n'),
    );
  });

  it('falls back to the Instagram name when no delivery details were saved', () => {
    const text = service.newOrderMessage({ ...order, delivery: null });
    expect(text).toContain('👤 Alexander Khanas @_khanas');
    expect(text).not.toContain('📞');
  });
});

describe('TelegramService: the agency lead card', () => {
  const CARD = {
    tenantId: 't1',
    conversationId: 'c1',
    kind: 'client' as const,
    customerName: 'Олена @olena.cafe',
    services: ['Ведення TikTok'],
    referral: false,
    answers: [
      { label: 'Ніша і сторінка', value: 'кавʼярня, @olena.cafe' },
      { label: 'Бюджет', value: 'до 20 тисяч' },
    ],
    missing: ['Мета', 'Хто в кадрі'],
    contact: { telegram: '@olena_cafe', phone: null, name: null, instagramOk: false },
    preferredCallTime: 'завтра після 15:00',
    summary: 'Кавʼярня хоче TikTok з нуля.',
  };

  it('writes the card as plain text: kind, services, what is known and not, contact, time, summary', () => {
    const { service } = setup();
    expect(service.leadCardMessage(CARD)).toBe(
      [
        '📝 Нова заявка · Клієнт',
        '👤 Олена @olena.cafe',
        '🎯 Ведення TikTok',
        '',
        'Що відомо:',
        '• Ніша і сторінка: кавʼярня, @olena.cafe',
        '• Бюджет: до 20 тисяч',
        "Не з'ясували: мета, хто в кадрі",
        '',
        '✈️ Telegram: @olena_cafe',
        '🗓 Зручний час для дзвінка: завтра після 15:00',
        '',
        '🤖 Підсумок від AI-агента: Кавʼярня хоче TikTok з нуля.',
      ].join('\n'),
    );
  });

  it('heads a vendor and a job seeker differently, and says when the contact prefers Instagram', () => {
    const { service } = setup();
    const vendor = service.leadCardMessage({ ...CARD, kind: 'vendor', contact: { ...CARD.contact, telegram: null, instagramOk: true } });
    expect(vendor.split('\n')[0]).toBe('🤝 Пропозиція від підрядника · низький пріоритет');
    expect(vendor).toContain("💬 Зв'язок: тут, в Instagram");
    expect(service.leadCardMessage({ ...CARD, kind: 'job_seeker', referral: true })).toContain('🧑‍🎨 Нова заявка · Кандидат');
  });

  it('sends the card to every chat the store connected, its request exactly as before when it has no buttons', async () => {
    const { service, calls } = setup(['111', '222']);
    await service.notifyLead(CARD);
    expect(calls.map((c) => (c.body as { chat_id: string }).chat_id)).toEqual(['111', '222']);
    expect(calls[0]).toEqual({ method: 'sendMessage', body: { chat_id: '111', text: service.leadCardMessage(CARD) } });
  });

  it('puts «Не лід — не відповідати» under the card as one inline button', async () => {
    const { service, calls } = setup(['111']);
    await service.notifyLead(CARD, [{ text: 'Не лід — не відповідати', data: 'eg:m:c-1' }]);
    expect(calls).toEqual([
      {
        method: 'sendMessage',
        body: {
          chat_id: '111',
          text: service.leadCardMessage(CARD),
          reply_markup: { inline_keyboard: [[{ text: 'Не лід — не відповідати', callback_data: 'eg:m:c-1' }]] },
        },
      },
    ]);
  });

  it('keeps every other notice a plain message', async () => {
    const { service, calls } = setup(['111']);
    await service.notifyHandoff({ tenantId: 't1', customerName: 'Олена', reason: 'needs_person', conversationId: 'c1' });
    await service.notifyLeadUpdate({
      tenantId: 't1',
      conversationId: 'c1',
      customerName: 'Олена',
      services: [],
      answers: [],
      preferredCallTime: null,
      telegram: null,
      phone: null,
    });
    for (const call of calls) expect(Object.keys(call.body as object).sort()).toEqual(['chat_id', 'text']);
  });

  it('writes «➕ Доповнення до заявки» with only what was added', () => {
    const { service } = setup();
    const text = service.leadUpdateMessage({
      tenantId: 't1',
      conversationId: 'c2',
      customerName: 'Олена @olena.cafe',
      services: [],
      answers: [
        { label: 'Мета', value: 'продажі' },
        { label: 'Бюджет', value: 'до 25 тисяч' },
      ],
      preferredCallTime: null,
      telegram: null,
      phone: '+380671234567',
    });
    expect(text).toBe(['➕ Доповнення до заявки', '👤 Олена @olena.cafe', '• Мета: продажі', '• Бюджет: до 25 тисяч', '📞 +380671234567'].join('\n'));
  });

  it('writes «Лід написав знову» with their message and the earlier request', () => {
    const { service } = setup();
    const text = service.leadWroteAgainMessage({
      tenantId: 't1',
      conversationId: 'c2',
      customerName: 'Олена @olena.cafe',
      lastMessage: 'Є новини?',
      submittedAt: new Date('2026-12-01T10:00:00Z'),
      services: ['Ведення TikTok'],
    });
    expect(text).toBe(['🔁 Лід написав знову', '👤 Олена @olena.cafe', '💬 «Є новини?»', 'Заявка від 01.12.2026: Ведення TikTok'].join('\n'));
  });
});
