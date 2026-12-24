import { parseCommand, TelegramService } from './telegram.service';

function setup(
  chatIds: string[] = ['111'],
  opts: { messageIds?: boolean; token?: boolean; failFor?: string; menu?: boolean; stores?: Array<{ tenant_id: string; agent_profile: string | null }> } = {},
) {
  const calls: Array<{ method: string; body: unknown }> = [];
  let nextId = 500;
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    const method = String(url).split('/').pop()!;
    const body = init.body instanceof FormData ? init.body : JSON.parse(String(init.body));
    calls.push({ method, body });
    if (opts.failFor && (body as { chat_id?: string }).chat_id === opts.failFor) {
      return { ok: false, status: 403, text: async () => 'Forbidden: bot was kicked' };
    }
    // The Bot API answers with the sent message; the older tests read nothing back.
    const answer = opts.messageIds ? JSON.stringify({ ok: true, result: { message_id: nextId++ } }) : '';
    return { ok: true, status: 200, text: async () => answer };
  }) as never;
  const values: Record<string, unknown> = {
    'telegram.botUsername': 'DirectMateBot',
    'teamQuestions.workerEnabled': opts.menu ?? true,
    ...(opts.token !== false && { 'telegram.botToken': 'token' }),
  };
  const config = { get: (key: string) => values[key] };
  const storeQuery = jest.fn(async (_sql: string, _params: unknown[]) => opts.stores ?? []);
  const storeConfigs = { findOne: async () => ({ handoffConfig: { telegramChatIds: chatIds } }), manager: { query: storeQuery } };
  const service = new TelegramService(config as never, {} as never, storeConfigs as never);
  return { service, calls, storeQuery };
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

    expect(handler).toHaveBeenCalledWith('cl:l1:y', '111', { messageId: 7, by: null, userId: null, text: 'У сторіс саме цей товар?' });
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

  const UPDATE = {
    tenantId: 't1',
    conversationId: 'c1',
    customerName: 'Олена',
    services: [],
    answers: [{ label: 'Бізнес-запит', value: 'ще одна сторінка' }, { label: 'Місто', value: 'Київ' }],
    preferredCallTime: null,
    telegram: '@olena_cafe',
    phone: null,
  };

  it("returns where the card went, so the lead's additions can be edited into it", async () => {
    const { service } = setup(['111', '222'], { messageIds: true });
    const sent = await service.notifyLead(CARD);
    expect(sent.map((m) => m.chatId).sort()).toEqual(['111', '222']);
    expect(sent.every((m) => typeof m.messageId === 'number')).toBe(true);
  });

  it("puts «✏️ Оновлено о …» above an edited card's header", () => {
    const { service } = setup();
    const lines = service.leadCardMessage(CARD, { updatedAt: '14:32' }).split('\n');
    expect(lines.slice(0, 2)).toEqual(['✏️ Оновлено о 14:32', '📝 Нова заявка · Клієнт']);
  });

  it('names what the contact added in the line under the card', () => {
    const { service } = setup();
    expect(service.leadAddedLine(UPDATE)).toBe('✏️ Контакт доповнив заявку: Бізнес-запит, Місто, Telegram. Картка вище оновлена.');
    expect(service.leadAddedLine({ ...UPDATE, answers: [], telegram: null })).toBe('✏️ Контакт доповнив заявку. Картка вище оновлена.');
  });

  it('edits the card in each chat with its button, then replies under it', async () => {
    const { service, calls } = setup(['111'], { messageIds: true });
    const card = [{ chatId: '111', messageId: 42 }];
    const button = { text: 'Не лід — не відповідати', data: 'eg:m:c-1' };
    expect(await service.updateLeadCard(card, 'NEW CARD', [button], UPDATE)).toBe(true);
    expect(calls[0]).toEqual({
      method: 'editMessageText',
      body: {
        chat_id: '111',
        message_id: 42,
        text: 'NEW CARD',
        reply_markup: { inline_keyboard: [[{ text: 'Не лід — не відповідати', callback_data: 'eg:m:c-1' }]] },
      },
    });
    expect(calls[1].method).toBe('sendMessage');
    expect(calls[1].body).toMatchObject({ chat_id: '111', text: service.leadAddedLine(UPDATE) });
    expect(JSON.stringify(calls[1].body)).toContain('42');
  });

  it('reports a card update that reached no chat, so the addition goes on its own', async () => {
    const { service } = setup(['111'], { messageIds: true, failFor: '111' });
    expect(await service.updateLeadCard([{ chatId: '111', messageId: 42 }], 'NEW CARD', undefined, UPDATE)).toBe(false);
    expect(await service.updateLeadCard([], 'NEW CARD', undefined, UPDATE)).toBe(false);
  });

  it("answers the lead's card with «Лід написав знову», else sends it on its own", async () => {
    const params = { tenantId: 't1', conversationId: 'c2', customerName: 'Олена', lastMessage: 'Привіт', submittedAt: null, services: [] };
    const under = setup(['111'], { messageIds: true });
    await under.service.notifyLeadWroteAgain(params, [{ chatId: '111', messageId: 42 }]);
    expect(under.calls).toHaveLength(1);
    expect(JSON.stringify(under.calls[0].body)).toContain('42');

    const alone = setup(['111'], { messageIds: true });
    await alone.service.notifyLeadWroteAgain(params);
    expect(alone.calls).toHaveLength(1);
    expect(Object.keys(alone.calls[0].body as object).sort()).toEqual(['chat_id', 'text']);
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

  it('says a complaint was left unanswered, and names a message to the team that failed (3e)', async () => {
    const { service, calls } = setup(['111']);
    await service.notifyHandoff({ tenantId: 't1', customerName: 'Олена', reason: 'complaint', conversationId: 'c1' });
    await service.notifyHandoff({ tenantId: 't1', customerName: 'Олена', reason: 'team_notice_failed', conversationId: 'c1' });
    await service.notifyHandoff({ tenantId: 't1', customerName: 'Олена', reason: 'needs_person', conversationId: 'c1' });
    const texts = calls.map((c) => (c.body as { text: string }).text);
    expect(texts[0]).toContain('⚠️ Скарга: AI-агент нічого не відповів');
    expect(texts[1]).toContain('⚠️ Не вдалося передати команді повідомлення клієнта');
    // A complaint has its own reason now: «скарга» left the person-decides one.
    expect(texts[2]).toContain('⚠️ Питання, яке вирішує людина (умови, договір, перенесення дзвінка, зупинка роботи)');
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

describe('TelegramService: commands (stage 3c)', () => {
  it('reads «/answer …» and «/answer@ourbot …», never another bot\'s command or plain talk', () => {
    expect(parseCommand('/answer так, ведемо', 'DirectMateBot')).toEqual({ name: 'answer', text: 'так, ведемо' });
    expect(parseCommand('/answer@DirectMateBot від 14 000\nна місяць', 'DirectMateBot')).toEqual({ name: 'answer', text: 'від 14 000\nна місяць' });
    expect(parseCommand('/ANSWER@directmatebot ok', '@DirectMateBot')).toEqual({ name: 'answer', text: 'ok' });
    expect(parseCommand('/answer', 'DirectMateBot')).toEqual({ name: 'answer', text: '' });
    expect(parseCommand('/answer@OtherBot так', 'DirectMateBot')).toBeNull();
    expect(parseCommand('так, ведемо LinkedIn', 'DirectMateBot')).toBeNull();
    expect(parseCommand('/answers так', 'DirectMateBot')).toEqual({ name: 'answers', text: 'так' });
  });

  it("passes a registered command to its handler and sends the handler's answer as a reply to the command", async () => {
    const { service, calls } = setup();
    const handler = jest.fn(async () => '✅ №12: передаю відповідь.');
    service.onCommand('answer', handler);
    const handled = await service.handleCommand({
      message_id: 77,
      chat: { id: -100123 },
      text: '/answer@DirectMateBot так, ведемо',
      reply_to_message: { message_id: 55 },
    });
    expect(handled).toBe(true);
    expect(handler).toHaveBeenCalledWith({ name: 'answer', chatId: '-100123', messageId: 77, text: 'так, ведемо', replyToMessageId: 55 });
    expect(calls).toEqual([
      {
        method: 'sendMessage',
        body: {
          chat_id: '-100123',
          text: '✅ №12: передаю відповідь.',
          reply_parameters: { message_id: 77, allow_sending_without_reply: true },
        },
      },
    ]);
  });

  it('stays quiet for a chat its handler turns down, a command nobody registered, and another bot\'s command', async () => {
    const { service, calls } = setup();
    service.onCommand('answer', async () => null);
    expect(await service.handleCommand({ message_id: 1, chat: { id: 9 }, text: '/answer так' })).toBe(true);
    expect(await service.handleCommand({ message_id: 2, chat: { id: 9 }, text: '/context щось' })).toBe(false);
    expect(await service.handleCommand({ message_id: 3, chat: { id: 9 }, text: '/answer@OtherBot так' })).toBe(false);
    expect(calls).toEqual([]);
  });

  it('answers a handler that throws with a line that nothing changed', async () => {
    const { service, calls } = setup();
    service.onCommand('answer', async () => {
      throw new Error('db down');
    });
    await service.handleCommand({ message_id: 4, chat: { id: 9 }, text: '/answer так' });
    expect((calls[0].body as { text: string }).text).toContain('Нічого не змінено');
  });

  it('sends a question to every chat the store connected and returns the message ids, skipping a chat that refused', async () => {
    jest.useFakeTimers();
    try {
      const { service, calls } = setup(['111', '222'], { messageIds: true, failFor: '222' });
      const pending = service.postToTenant('t1', '❓ Питання №12');
      await jest.runAllTimersAsync();
      const sent = await pending;
      expect(sent).toEqual([{ chatId: '111', messageId: 500 }]);
      // Each chat on its own, the refusing one retried: a plain message, no parse mode, no buttons.
      expect(calls[0]).toEqual({ method: 'sendMessage', body: { chat_id: '111', text: '❓ Питання №12' } });
      expect(calls.filter((c) => (c.body as { chat_id: string }).chat_id === '222')).toHaveLength(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('replies in each chat to the given message, and returns what went out', async () => {
    const { service, calls } = setup([], { messageIds: true });
    const sent = await service.replyIn(
      [
        { chatId: '111', messageId: 10 },
        { chatId: '222', messageId: 20 },
      ],
      '⏰ №12 без відповіді',
    );
    expect(sent).toEqual([
      { chatId: '111', messageId: 500 },
      { chatId: '222', messageId: 501 },
    ]);
    expect(calls[1].body).toEqual({
      chat_id: '222',
      text: '⏰ №12 без відповіді',
      reply_parameters: { message_id: 20, allow_sending_without_reply: true },
    });
  });

  it('registers the command menu for private chats and every group, and nothing without a bot token', async () => {
    const { service, calls } = setup();
    await service.setCommands([{ command: 'answer', description: 'Відповісти на питання AI-агента' }]);
    expect(calls).toEqual([
      { method: 'setMyCommands', body: { commands: [{ command: 'answer', description: 'Відповісти на питання AI-агента' }], scope: { type: 'default' } } },
      {
        method: 'setMyCommands',
        body: { commands: [{ command: 'answer', description: 'Відповісти на питання AI-агента' }], scope: { type: 'all_group_chats' } },
      },
    ]);
    const tokenless = setup([], { token: false });
    await tokenless.service.setCommands([{ command: 'answer', description: 'x' }]);
    expect(tokenless.calls).toEqual([]);
    expect(tokenless.service.configured()).toBe(false);
  });
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('TelegramService: cards with buttons, edits and replies (stage 6)', () => {
  const rows = [
    [
      { text: '✅ Надіслати', data: 'rd:a:1' },
      { text: '✏️ Переробити', data: 'rd:r:1' },
    ],
    [{ text: '🚫 Не надсилати', data: 'rd:x:1' }],
  ];

  it('posts a message with rows of buttons to every chat of the store and returns the message ids', async () => {
    const { service, calls } = setup(['111', '222'], { messageIds: true });
    const sent = await service.postToTenant('t1', 'Чернетка', rows);
    expect(sent.map((m) => m.chatId).sort()).toEqual(['111', '222']);
    expect(calls[0].body).toMatchObject({
      text: 'Чернетка',
      reply_markup: {
        inline_keyboard: [
          [{ text: '✅ Надіслати', callback_data: 'rd:a:1' }, { text: '✏️ Переробити', callback_data: 'rd:r:1' }],
          [{ text: '🚫 Не надсилати', callback_data: 'rd:x:1' }],
        ],
      },
    });
    const plain = setup(['111'], { messageIds: true });
    await plain.service.postToTenant('t1', 'Питання');
    expect(plain.calls[0].body).toEqual({ chat_id: '111', text: 'Питання' });
  });

  it('rewrites messages it sent, with new buttons or none, and never throws', async () => {
    const { service, calls } = setup();
    await service.editMessages([{ chatId: '111', messageId: 7 }, { chatId: '222', messageId: 9 }], '✅ Схвалено', [rows[1][0]]);
    expect(calls).toEqual([
      { method: 'editMessageText', body: { chat_id: '111', message_id: 7, text: '✅ Схвалено', reply_markup: { inline_keyboard: [[{ text: '🚫 Не надсилати', callback_data: 'rd:x:1' }]] } } },
      { method: 'editMessageText', body: { chat_id: '222', message_id: 9, text: '✅ Схвалено', reply_markup: { inline_keyboard: [[{ text: '🚫 Не надсилати', callback_data: 'rd:x:1' }]] } } },
    ]);
    const gone = setup(['111'], { failFor: '111' });
    await expect(gone.service.editMessages([{ chatId: '111', messageId: 7 }], 'x')).resolves.toBeUndefined();
    expect(gone.calls[0].body).toEqual({ chat_id: '111', message_id: 7, text: 'x' });
  });

  it('tells a tap handler which message was tapped, its text as the chat shows it, and by whom', async () => {
    const { service } = setup();
    const handler = jest.fn(async () => null);
    service.onCallback('rd', handler);
    await service.handleCallback({ id: 'q1', data: 'rd:a:1', from: { id: 5, first_name: 'Оля', username: 'olya' }, message: { message_id: 7, chat: { id: 111 }, text: 'Чернетка' } });
    await service.handleCallback({ id: 'q2', data: 'rd:a:1', from: { id: 6, username: 'max' }, message: { message_id: 8, chat: { id: 111 }, caption: 'Підпис', photo: [{}] } });
    await service.handleCallback({ id: 'q3', data: 'rd:a:1', from: { id: 7 }, message: { message_id: 9, chat: { id: 111 } } });
    expect(handler).toHaveBeenNthCalledWith(1, 'rd:a:1', '111', { messageId: 7, by: 'Оля', userId: 5, text: 'Чернетка' });
    expect(handler).toHaveBeenNthCalledWith(2, 'rd:a:1', '111', { messageId: 8, by: '@max', userId: 6, text: 'Підпис' });
    expect(handler).toHaveBeenNthCalledWith(3, 'rd:a:1', '111', { messageId: 9, by: null, userId: 7, text: null });
  });

  it('lets a handler answer with a toast alone, leaving the message and its buttons', async () => {
    const { service, calls } = setup();
    service.onCallback('rd', async () => ({ toast: 'Напишіть у відповідь на чернетку, що змінити' }));
    await service.handleCallback({ id: 'q1', data: 'rd:r:1', message: { message_id: 7, chat: { id: 111 }, text: 'Чернетка' } });
    expect(calls).toEqual([{ method: 'answerCallbackQuery', body: { callback_query_id: 'q1', text: 'Напишіть у відповідь на чернетку, що змінити' } }]);
  });

  it('asks under a message with the reply box open for the person it names alone', async () => {
    const { service, calls } = setup(['111'], { messageIds: true });
    const question = { text: '✏️ Оля, що змінити?', hint: 'Що змінити?' };
    expect(await service.askInReply({ chatId: '111', messageId: 7 }, question, { id: 5, name: 'Оля' })).toEqual({ chatId: '111', messageId: 500 });
    expect(calls).toEqual([
      {
        method: 'sendMessage',
        body: {
          chat_id: '111',
          text: '✏️ Оля, що змінити?',
          // Offsets count UTF-16 units: ✏️ is two.
          entities: [{ type: 'text_mention', offset: 3, length: 3, user: { id: 5 } }],
          reply_markup: { force_reply: true, input_field_placeholder: 'Що змінити?', selective: true },
          reply_parameters: { message_id: 7, allow_sending_without_reply: true },
        },
      },
    ]);
  });

  it('opens the box for everyone when it names nobody, and returns null when the question did not go out', async () => {
    const { service, calls } = setup(['111'], { messageIds: true });
    await service.askInReply({ chatId: '111', messageId: 7 }, { text: 'Що змінити?', hint: 'x' }, null);
    expect(calls[0].body).toMatchObject({ reply_markup: { force_reply: true, input_field_placeholder: 'x' } });
    expect(calls[0].body).not.toHaveProperty('entities');
    expect((calls[0].body as { reply_markup: object }).reply_markup).not.toHaveProperty('selective');
    const gone = setup(['111'], { failFor: '111' });
    expect(await gone.service.askInReply({ chatId: '111', messageId: 7 }, { text: 'Що змінити?', hint: 'x' }, null)).toBeNull();
    const off = setup(['111'], { token: false });
    expect(await off.service.askInReply({ chatId: '111', messageId: 7 }, { text: 'Що змінити?', hint: 'x' }, null)).toBeNull();
  });

  it('lets a handler rewrite the message with other buttons', async () => {
    const { service, calls } = setup();
    service.onCallback('rd', async () => ({ toast: 'Схвалено', text: '✅ Схвалено · надішлю о 14:32', buttons: [rows[1][0]] }));
    await service.handleCallback({ id: 'q1', data: 'rd:a:1', message: { message_id: 7, chat: { id: 111 }, text: 'Чернетка' } });
    expect(calls[1]).toEqual({
      method: 'editMessageText',
      body: { chat_id: '111', message_id: 7, text: '✅ Схвалено · надішлю о 14:32', reply_markup: { inline_keyboard: [[{ text: '🚫 Не надсилати', callback_data: 'rd:x:1' }]] } },
    });
  });

  it('passes a plain reply to the handler that knows the replied-to message, and answers as a reply', async () => {
    const { service, calls } = setup();
    const others = jest.fn(async () => null);
    const drafts = jest.fn(async () => ({ answer: '✏️ Переробляю' }));
    const never = jest.fn(async () => ({ answer: 'не має дійти' }));
    service.onReply(others);
    service.onReply(drafts);
    service.onReply(never);
    const handled = await service.handleReply({
      message_id: 42,
      chat: { id: 111 },
      from: { id: 5, first_name: 'Оля' },
      text: '  коротше, і без ціни ',
      reply_to_message: { message_id: 7 },
    });
    expect(handled).toBe(true);
    expect(drafts).toHaveBeenCalledWith({ chatId: '111', messageId: 42, replyToMessageId: 7, text: 'коротше, і без ціни', by: 'Оля' });
    expect(never).not.toHaveBeenCalled();
    expect(calls).toEqual([
      { method: 'sendMessage', body: { chat_id: '111', text: '✏️ Переробляю', reply_parameters: { message_id: 42, allow_sending_without_reply: true } } },
    ]);
  });

  it('reads nothing that is not a reply, and stays quiet when no handler knows the message or has nothing to say', async () => {
    const { service, calls } = setup();
    const handler = jest.fn(async () => null);
    service.onReply(handler);
    expect(await service.handleReply({ message_id: 1, chat: { id: 111 }, text: 'просто розмова' })).toBe(false);
    expect(await service.handleReply({ message_id: 2, chat: { id: 111 }, text: '   ', reply_to_message: { message_id: 7 } })).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    expect(await service.handleReply({ message_id: 3, chat: { id: 111 }, text: 'Оль, глянь', reply_to_message: { message_id: 7 } })).toBe(false);
    const silent = setup();
    silent.service.onReply(async () => ({ answer: null }));
    expect(await silent.service.handleReply({ message_id: 3, chat: { id: 111 }, text: 'ок', reply_to_message: { message_id: 7 } })).toBe(true);
    expect([...calls, ...silent.calls]).toEqual([]);
  });

  it('pauses a store in hybrid mode when its last chat is disconnected: nobody could approve a reply', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const repo = (chatIds: string[]) => ({
      findOne: async () => ({ id: 'sc1', handoffConfig: { telegramChatIds: chatIds } }),
      update: async (_id: string, patch: Record<string, unknown>) => void updates.push(patch),
      manager: { query: async (sql: string, params: unknown[]) => void queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }) },
    });
    const config = { get: () => undefined };
    await new TelegramService(config as never, {} as never, repo(['111', '222']) as never).removeChatId('t1', '111');
    expect(updates[0]).toMatchObject({ handoffConfig: { telegramChatIds: ['222'] } });
    // A chat is left: the mode stays.
    expect(queries).toEqual([]);
    await new TelegramService(config as never, {} as never, repo(['111']) as never).removeChatId('t1', '111');
    expect(queries).toHaveLength(1);
    expect(queries[0].params).toEqual(['t1']);
    expect(queries[0].sql).toContain("SET operating_mode = 'paused', stopped_from_mode = 'hybrid'");
    expect(queries[0].sql).toContain("WHERE tenant_id = $1 AND operating_mode = 'hybrid'");
  });

  it('finds every store a chat is connected to, with its agent profile', async () => {
    const { service, storeQuery } = setup(['111'], { stores: [{ tenant_id: 't1', agent_profile: 'agency' }, { tenant_id: 't2', agent_profile: null }] });
    expect(await service.tenantsOfChat('111')).toEqual([
      { tenantId: 't1', agentProfile: 'agency' },
      { tenantId: 't2', agentProfile: 'shop' },
    ]);
    expect(storeQuery.mock.calls[0][1]).toEqual(['111']);
    expect(storeQuery.mock.calls[0][0]).toContain("(handoff_config -> 'telegramChatIds') @> jsonb_build_array($1::text)");
  });

  it('registers at startup the menu of every command that has a description, never from the CLI scripts', async () => {
    const { service, calls } = setup();
    service.onCommand('answer', async () => null, 'Відповісти на питання AI-агента');
    service.onCommand('stop', async () => null, 'Поставити AI-агента на паузу');
    service.onCommand('hidden', async () => null);
    service.onApplicationBootstrap();
    await flush();
    await flush();
    expect(calls.map((c) => c.method)).toEqual(['setMyCommands', 'setMyCommands']);
    expect((calls[0].body as { commands: unknown }).commands).toEqual([
      { command: 'answer', description: 'Відповісти на питання AI-агента' },
      { command: 'stop', description: 'Поставити AI-агента на паузу' },
    ]);
    const cli = setup(['111'], { menu: false });
    cli.service.onCommand('answer', async () => null, 'x');
    cli.service.onApplicationBootstrap();
    await flush();
    expect(cli.calls).toEqual([]);
  });
});

describe('TelegramService: connecting a chat', () => {
  /** A store with one valid code («good») and its own chats, against fake repositories. */
  function connecting() {
    const t = setup(['111']);
    const saved: Array<Record<string, unknown>> = [];
    const updates: Array<Record<string, unknown>> = [];
    const tokens = {
      create: (entity: Record<string, unknown>) => entity,
      save: async (entity: Record<string, unknown>) => void saved.push(entity),
      findOne: async ({ where }: { where: { token: string } }) => (where.token === 'good' ? { token: 'good', tenantId: 't1', usedAt: null } : null),
    };
    const configs = {
      findOne: async () => ({ id: 'sc1', handoffConfig: { telegramChatIds: ['111'] } }),
      update: async (_id: string, patch: Record<string, unknown>) => void updates.push(patch),
      manager: { query: async () => [{ name: 'Студія «Ранок»' }] },
    };
    const values: Record<string, unknown> = { 'telegram.botUsername': 'DirectMateBot', 'telegram.botToken': 'token' };
    const service = new TelegramService({ get: (key: string) => values[key] } as never, tokens as never, configs as never);
    return { service, calls: t.calls, saved, updates };
  }

  it('makes two links from one code: a private chat and a group to pick', async () => {
    const { service, saved } = connecting();
    const { token, deepLink, groupLink } = await service.generateConnectToken('t1');
    expect(deepLink).toBe(`https://t.me/DirectMateBot?start=${token}`);
    expect(groupLink).toBe(`https://t.me/DirectMateBot?startgroup=${token}`);
    expect(saved).toHaveLength(1);
  });

  it('connects a private chat («/start code») and a group («/start@DirectMateBot code»), and names the store', async () => {
    for (const [text, id] of [['/start good', 222], ['/start@DirectMateBot good', -333]] as const) {
      const { service, calls, updates } = connecting();
      await service.handleUpdate({ message: { message_id: 1, chat: { id }, text } });
      expect(updates).toEqual([{ handoffConfig: { telegramChatIds: ['111', String(id)] } }]);
      expect(calls).toEqual([
        { method: 'sendMessage', body: { chat_id: String(id), text: '✅ Telegram підключено до «Студія «Ранок»». Сюди надходитимуть сповіщення AI-агента.' } },
      ]);
    }
  });

  it('says so when the code is no longer good, and ignores a bare /start and one for another bot', async () => {
    const { service, calls, updates } = connecting();
    await service.handleUpdate({ message: { message_id: 1, chat: { id: 222 }, text: '/start used' } });
    expect(calls).toHaveLength(1);
    expect((calls[0].body as { text: string }).text).toContain('Код підключення недійсний');
    await service.handleUpdate({ message: { message_id: 2, chat: { id: 222 }, text: '/start' } });
    await service.handleUpdate({ message: { message_id: 3, chat: { id: -333 }, text: '/start@OtherBot good' } });
    expect(calls).toHaveLength(1);
    expect(updates).toEqual([]);
  });

  it('routes every other update: a tap, a command, a reply; plain talk and unknown updates go nowhere', async () => {
    const { service } = connecting();
    const tap = jest.spyOn(service, 'handleCallback').mockResolvedValue();
    const command = jest.spyOn(service, 'handleCommand').mockResolvedValue(true);
    const reply = jest.spyOn(service, 'handleReply').mockResolvedValue(true);
    const chat = { id: 111 };
    await service.handleUpdate({ callback_query: { id: 'q1' } });
    await service.handleUpdate({ message: { message_id: 1, chat, text: '/answer так' } });
    await service.handleUpdate({ message: { message_id: 2, chat, text: 'коротше', reply_to_message: { message_id: 7 } } });
    await service.handleUpdate({ message: { message_id: 3, chat, text: 'просто розмова' } });
    await service.handleUpdate({ message: { message_id: 4, chat } });
    await service.handleUpdate({});
    await service.handleUpdate(undefined);
    expect([tap.mock.calls.length, command.mock.calls.length, reply.mock.calls.length]).toEqual([1, 1, 1]);
  });
});

describe('TelegramService: a group that becomes a supergroup', () => {
  const OLD = '-55';
  const NEW = '-100777';

  /** Telegram refuses the old id with the new one; the database records moves like the real table. */
  function moving(opts: { moved?: boolean } = {}) {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    let nextId = 900;
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(String(init.body));
      calls.push({ method: String(url).split('/').pop()!, body });
      if (body.chat_id === OLD) {
        const refusal = { ok: false, error_code: 400, description: 'Bad Request: group chat was upgraded', parameters: { migrate_to_chat_id: Number(NEW) } };
        return { ok: false, status: 400, text: async () => JSON.stringify(refusal) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { message_id: nextId++ } }) };
    }) as never;
    const moves = new Map<string, string>(opts.moved ? [[OLD, NEW]] : []);
    const writes: Array<{ sql: string; params: unknown[] }> = [];
    const query = async (sql: string, params: string[]) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT to_chat_id FROM telegram_chat_moves')) return moves.has(params[0]) ? [{ to_chat_id: moves.get(params[0]) }] : [];
      writes.push({ sql: s, params });
      if (s.startsWith('INSERT INTO telegram_chat_moves')) {
        if (moves.has(params[0])) return [];
        moves.set(params[0], params[1]);
        return [{ from_chat_id: params[0] }];
      }
      return [[], 0];
    };
    const configs = {
      findOne: async () => ({ handoffConfig: { telegramChatIds: [moves.get(OLD) ?? OLD] } }),
      manager: { query, transaction: async (work: (m: { query: typeof query }) => unknown) => work({ query }) },
    };
    const config = { get: (key: string) => (key === 'telegram.botToken' ? 'token' : undefined) };
    return { service: new TelegramService(config as never, {} as never, configs as never), calls, writes };
  }

  it('records the move once, swaps the id in every store, and drops the old card from drafts still waiting', async () => {
    const { service, writes } = moving();
    // Telegram says it in both chats.
    await service.handleUpdate({ message: { message_id: 1, chat: { id: Number(OLD) }, migrate_to_chat_id: Number(NEW) } });
    expect(writes.map((w) => w.sql.split(' ').slice(0, 3).join(' '))).toEqual([
      'INSERT INTO telegram_chat_moves',
      'UPDATE store_configs SET',
      'UPDATE store_configs SET',
      'UPDATE reply_drafts SET',
    ]);
    expect(writes[1].params).toEqual([OLD, NEW]);
    expect(writes[1].sql).toContain("(handoff_config -> 'telegramChatIds') @> jsonb_build_array($1::text)");
    expect(writes[3].params).toEqual([OLD]);
    expect(writes[3].sql).toContain("WHERE status = 'pending'");
    await service.handleUpdate({ message: { message_id: 1, chat: { id: Number(NEW) }, migrate_from_chat_id: Number(OLD) } });
    // The second notice finds the move recorded and changes nothing.
    expect(writes).toHaveLength(5);
  });

  it('sends a refused message once more to the new chat, no longer a reply, and says where it went', async () => {
    const { service, calls, writes } = moving();
    expect(await service.replyIn([{ chatId: OLD, messageId: 7 }], '⏰ Чернетка чекає')).toEqual([{ chatId: NEW, messageId: 900 }]);
    expect(calls).toEqual([
      { method: 'sendMessage', body: { chat_id: OLD, text: '⏰ Чернетка чекає', reply_parameters: { message_id: 7, allow_sending_without_reply: true } } },
      { method: 'sendMessage', body: { chat_id: NEW, text: '⏰ Чернетка чекає' } },
    ]);
    expect(writes[0].params).toEqual([OLD, NEW]);
    const cards = moving();
    expect(await cards.service.postToTenant('t1', 'Чернетка')).toEqual([{ chatId: NEW, messageId: 900 }]);
    const asked = moving();
    expect(await asked.service.askInReply({ chatId: OLD, messageId: 7 }, { text: 'Що змінити?', hint: 'x' }, null)).toEqual({ chatId: NEW, messageId: 900 });
  });

  it('does not repeat an edit in the new chat: the message is not there', async () => {
    const { service, calls, writes } = moving();
    await service.editMessages([{ chatId: OLD, messageId: 7 }], '✅ Схвалено');
    expect(calls).toHaveLength(1);
    expect(writes[0].sql).toContain('INSERT INTO telegram_chat_moves');
  });

  it("hands a tap, a command and a reply from the old id over under the new one; the tapped message is edited where it is", async () => {
    const { service, calls } = moving({ moved: true });
    const tap = jest.fn(async () => '✅ Готово');
    const command = jest.fn(async () => null);
    const reply = jest.fn(async () => null);
    service.onCallback('rd', tap);
    service.onCommand('answer', command);
    service.onReply(reply);
    const chat = { id: Number(OLD) };
    await service.handleUpdate({ callback_query: { id: 'q1', data: 'rd:a:1', message: { message_id: 7, chat, text: 'Чернетка' } } });
    // No message id: 7 is another message in the new chat.
    expect(tap).toHaveBeenCalledWith('rd:a:1', NEW, { messageId: null, by: null, userId: null, text: 'Чернетка' });
    expect(calls[1]).toMatchObject({ method: 'editMessageText', body: { chat_id: OLD, message_id: 7 } });
    await service.handleUpdate({ message: { message_id: 8, chat, text: '/answer так' } });
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ chatId: NEW }));
    await service.handleUpdate({ message: { message_id: 9, chat, text: 'коротше', reply_to_message: { message_id: 7 } } });
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ chatId: NEW }));
  });
});
