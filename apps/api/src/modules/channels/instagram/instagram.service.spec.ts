import { createHmac } from 'crypto';
import { ConversationStatus, MessageRole } from '@direct-mate/shared';
import { InstagramService } from './instagram.service';
import { SendStoppedError } from './instagram-sender.service';
import type { IgAccount } from './instagram-sender.service';
import type { TurnRunResult } from '../../conversations/turn-runner.service';

// Webhook fixtures through the Instagram service, with every dependency faked:
// what's under test is intake, the reply timer, delivery and echo handling.

const SHOP = 'ig-shop';
const CUSTOMER = 'ig-customer';
/** A claim's time, as Postgres writes it. */
const OWED = '2026-12-24 10:00:00.123456+00';

function runResult(over: Partial<TurnRunResult> = {}): TurnRunResult {
  return {
    status: 'replied',
    messages: [
      { kind: 'welcome', text: 'Вітаю, з вами AI-асистент', messageId: 'm-welcome' },
      { kind: 'reply', text: 'Так, є в L — 3300 грн.', imageUrls: ['/uploads/a.jpg'], messageId: 'm-reply' },
    ],
    handoff: null,
    committed: { orderId: null, paymentDetailsSent: false },
    agent: null,
    traceId: 'trace',
    ...over,
  };
}

function setup(opts: {
  operatingMode?: string;
  directRead?: boolean;
  directReply?: boolean;
  run?: TurnRunResult;
  ownMids?: string[];
  ownAfterRecheck?: string[];
  recentBotTexts?: string[];
  sendFails?: boolean;
  appId?: string;
  albumSent?: boolean;
  loginMethod?: 'instagram' | 'unified';
  profile?: string;
  agencyConfig?: unknown;
  /** «/stop» lands during the send: the store reads as paused from this check on (1 = before the first message). */
  pausedFromCheck?: number;
  /** A text stopped part-way had this many parts out already. */
  partsOutWhenStopped?: number;
  /** Hybrid mode: what `ReplyDraftsService.next` says this conversation needs, and what sending a draft returns. */
  nextStep?: { do: 'run' } | { do: 'idle' } | { do: 'revise'; draftId: string } | { do: 'send'; draftId: string } | { do: 'wait'; until: Date };
  sendDraft?: TurnRunResult;
  /** Rows for a query, when this test needs its own; undefined leaves the default. */
  onQuery?: (sql: string, params: unknown[]) => unknown[] | undefined;
} = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const savedMids = new Set<string>();
  const ownMids = new Set(opts.ownMids ?? []);
  let modeChecks = 0;

  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
      queries.push({ sql, params });
      const own = opts.onQuery?.(sql, params);
      if (own) return own;
      if (sql.includes('SELECT external_user_id FROM customers')) return [{ external_user_id: CUSTOMER }];
      if (sql.includes('SELECT full_name, username FROM customers')) return [{ full_name: 'Іван', username: 'ivan' }];
      if (sql.includes('SELECT text FROM messages')) return (opts.recentBotTexts ?? []).map((text) => ({ text }));
      if (sql.includes('SELECT operating_mode FROM store_configs')) {
        modeChecks += 1;
        return [{ operating_mode: opts.pausedFromCheck && modeChecks >= opts.pausedFromCheck ? 'paused' : 'active' }];
      }
      return [];
    }),
  };
  const conversations = {
    findOrCreateCustomer: jest.fn(async () => ({ id: 'cust1', username: 'ivan' })),
    findOrCreateConversation: jest.fn(async () => ({ conversation: { id: 'conv1' } })),
    saveChannelMessage: jest.fn(
      async (_c: string, _t: string, _role: MessageRole, _text: string, mid: string, _attachments: unknown, _owes?: unknown) => {
        if (savedMids.has(mid)) return null;
        savedMids.add(mid);
        return `row-${mid}`;
      },
    ),
    updateCustomer: jest.fn(),
    findCustomer: jest.fn(async () => ({ id: 'cust1' })),
    findConversationByCustomer: jest.fn(async () => ({ id: 'conv1', customerId: 'cust1', status: ConversationStatus.Active })),
    takeover: jest.fn(),
    escalate: jest.fn(),
    release: jest.fn(),
  };
  const sender = {
    sendText: jest.fn(async (_account: IgAccount, _to: unknown, text: string, ctx?: { proceed?: () => Promise<boolean> }) => {
      // As the real sender: asked before each part, and stopped with the ids that had gone out.
      if (opts.pausedFromCheck && ctx?.proceed && !(await ctx.proceed())) {
        throw new SendStoppedError(Array.from({ length: opts.partsOutWhenStopped ?? 0 }, (_, i) => `mid-part-${i}`));
      }
      if (opts.sendFails && !text.startsWith('Вітаю')) throw new Error('Meta 500');
      return [`mid-${text.length}`];
    }),
    sendImages: jest.fn(async (_account: IgAccount, _to: unknown, _urls: string[]) => ['mid-album']),
    sentAlbumRecently: jest.fn((_conversationId: string) => opts.albumSent ?? false),
    isOwnMessage: jest.fn(async (mid: string) => ownMids.has(mid)),
    messageText: jest.fn(async (_t: string, mid: string) => (mid === 'bot-mid' ? 'Сорочка льон — 3300 грн' : null)),
    pruneSentIds: jest.fn(),
  };
  const runner = {
    run: jest.fn(async (_input: Record<string, unknown>) => opts.run ?? runResult()),
    sendDraft: jest.fn(async (_input: Record<string, unknown>) => opts.sendDraft ?? runResult()),
  };
  const handoffNotices = { send: jest.fn(async (_params: Record<string, unknown>) => undefined) };
  const learning = { recordCustomerMessage: jest.fn(), recordBotAnalysis: jest.fn(), recordManagerReply: jest.fn() };
  const media = {
    attachmentFor: jest.fn(async (_t: string, ref: { type: string; mediaId: string }) => ({
      ...ref,
      url: '/uploads/customer-media/t1/copy.jpg',
    })),
  };
  const conversationRepo = { find: jest.fn(async () => []), update: jest.fn() };
  const contentMedia = { startForMessage: jest.fn() };
  const voice = { startForMessage: jest.fn() };
  const engagement = { managerReplied: jest.fn(async () => ({ pauseMs: 6 * 60 * 60 * 1000, asked: true })) };
  const teamQuestions = { managerWrote: jest.fn(async (_tenantId: string, _conversationId: string) => 1) };
  const replyDrafts = {
    next: jest.fn(async (_tenantId: string, _conversationId: string) => opts.nextStep ?? { do: 'run' }),
    contactWrote: jest.fn(async (_tenantId: string, _conversationId: string) => undefined),
    managerWrote: jest.fn(async (_tenantId: string, _conversationId: string) => undefined),
    delivered: jest.fn(async (_tenantId: string, _draftId: string, _how: string) => undefined),
    reworkEnded: jest.fn(async (_tenantId: string, _draftId: string, _into: string) => undefined),
    cancel: jest.fn(async (_tenantId: string, _draftId: string, _reason: string) => undefined),
  };
  const followUps = {
    contactWrote: jest.fn(async (_tenantId: string, _customerId: string) => undefined),
    managerWrote: jest.fn(async (_tenantId: string, _conversationId: string) => undefined),
  };
  const recovery = {
    settled: jest.fn(async (_conversationId: string, _owedSince: string) => undefined),
    rearm: jest.fn(async (_running: string[]) => undefined),
    unsent: jest.fn(async (_running: string[]): Promise<unknown[]> => []),
  };

  const service = new InstagramService(
    {
      get: (key: string) =>
        ({
          'instagram.debounceMs': 5000,
          'meta.appId': opts.appId ?? '777',
          'meta.instagramAppId': '888',
          'meta.appSecret': 'meta-secret',
          'meta.instagramAppSecret': 'ig-secret',
        })[key],
    } as never,
    conversations as never,
    {
      findByExternalAccountId: async (id: string) =>
        id === SHOP
          ? { id: 'conn1', tenantId: 't1', accessTokenEncrypted: 'enc', externalAccountId: SHOP, loginMethod: opts.loginMethod ?? 'unified' }
          : null,
    } as never,
    { decrypt: () => 'token' } as never,
    handoffNotices as never,
    conversationRepo as never,
    learning as never,
    { handleComment: jest.fn(async () => undefined) } as never,
    dataSource as never,
    runner as never,
    {
      load: async () => ({
        profile: opts.profile ?? 'shop',
        agencyConfig: opts.agencyConfig ?? null,
        operatingMode: opts.operatingMode ?? 'active',
        directRead: opts.directRead ?? true,
        directReply: opts.directReply ?? true,
      }),
    } as never,
    media as never,
    sender as never,
    contentMedia as never,
    voice as never,
    engagement as never,
    teamQuestions as never,
    replyDrafts as never,
    followUps as never,
    recovery as never,
  );

  /** Wait for queued intake to finish. */
  const settle = () => Promise.all([...(service as unknown as { intakeQueues: Map<string, Promise<void>> }).intakeQueues.values()]);
  const answer = (row: Partial<{ reply_rerun: boolean }> = {}) =>
    (service as unknown as { answer: (r: unknown) => Promise<void> }).answer({
      id: 'conv1',
      tenant_id: 't1',
      customer_id: 'cust1',
      channel_account_id: SHOP,
      reply_rerun: false,
      owed_since: OWED,
      ...row,
    });
  const timerArms = () => queries.filter((q) => q.sql.includes('SET reply_due_at = now() + make_interval')).length;
  const promote = (ids: string[]) => ids.forEach((id) => ownMids.add(id));
  for (const id of opts.ownAfterRecheck ?? []) setTimeout(() => promote([id]), 1000);

  return {
    service,
    queries,
    conversations,
    conversationRepo,
    sender,
    runner,
    handoffNotices,
    learning,
    media,
    contentMedia,
    voice,
    engagement,
    teamQuestions,
    replyDrafts,
    followUps,
    recovery,
    settle,
    answer,
    timerArms,
  };
}

const inbound = (message: Record<string, unknown>) => ({
  object: 'instagram',
  entry: [{ id: SHOP, messaging: [{ sender: { id: CUSTOMER }, recipient: { id: SHOP }, timestamp: 1, message }] }],
}) as never;
const echo = (message: Record<string, unknown>) => ({
  object: 'instagram',
  entry: [
    { id: SHOP, messaging: [{ sender: { id: SHOP }, recipient: { id: CUSTOMER }, timestamp: 1, message: { is_echo: true, ...message } }] },
  ],
}) as never;

describe('InstagramService intake', () => {
  it("keeps no DM, and no manager's reply, until the owner allows reading or replying", async () => {
    const t = setup({ directRead: false, directReply: false });
    await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт', attachments: [{ type: 'image', payload: { url: 'https://cdn/p.jpg' } }] }));
    await t.settle();
    expect(t.conversations.findOrCreateCustomer).not.toHaveBeenCalled();
    expect(t.conversations.saveChannelMessage).not.toHaveBeenCalled();
    expect(t.media.attachmentFor).not.toHaveBeenCalled();
    expect(t.timerArms()).toBe(0);

    await (t.service as unknown as { handleEcho: (m: unknown, e: string) => Promise<void> }).handleEcho(
      { sender: { id: SHOP }, recipient: { id: CUSTOMER }, message: { is_echo: true, mid: 'e1', text: 'Добрий день' } },
      SHOP,
    );
    expect(t.conversations.saveChannelMessage).not.toHaveBeenCalled();
  });

  it('keeps DMs with either permission alone', async () => {
    for (const perms of [{ directRead: true, directReply: false }, { directRead: false, directReply: true }]) {
      const t = setup(perms);
      await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
      await t.settle();
      expect(t.conversations.saveChannelMessage).toHaveBeenCalledTimes(1);
    }
  });

  it('saves a redelivered message once and arms the reply timer once', async () => {
    const t = setup();
    await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
    await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
    await t.settle();

    expect(t.conversations.saveChannelMessage).toHaveBeenCalledTimes(2);
    expect(t.timerArms()).toBe(1);
  });

  it('ends the webhook once the message is saved, before the photo is copied and the timer set', async () => {
    const t = setup();
    let copied: () => void = () => undefined;
    t.media.attachmentFor.mockImplementation(
      (_t, ref) => new Promise((resolve) => (copied = () => resolve({ ...ref, url: '/uploads/customer-media/t1/copy.jpg' }))),
    );
    await t.service.handleWebhook(inbound({ mid: 'p1', attachments: [{ type: 'image', payload: { url: 'https://cdn/p.jpg' } }] }));
    expect(t.conversations.saveChannelMessage).toHaveBeenCalledTimes(1);
    expect(t.timerArms()).toBe(0);

    copied();
    await t.settle();
    expect(t.timerArms()).toBe(1);
  });

  it("fails the webhook when a message can't be saved, and keeps it when Meta sends it again", async () => {
    const t = setup();
    const down = Object.assign(new Error('terminating connection'), { code: '57P01' });
    t.conversations.saveChannelMessage.mockRejectedValueOnce(down).mockRejectedValueOnce(down);
    const delivery = inbound({ mid: 'm1', text: 'Привіт' });
    await expect(t.service.handleWebhook(delivery)).rejects.toThrow('terminating connection');
    await t.settle();
    expect(t.timerArms()).toBe(0);

    await t.service.handleWebhook(delivery);
    await t.settle();
    expect(t.timerArms()).toBe(1);
  });

  it("tries a save twice itself, and one message that can't be saved doesn't stop the sender's next", async () => {
    const t = setup();
    t.conversations.saveChannelMessage.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }));
    await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
    await t.settle();
    expect(t.timerArms()).toBe(1);

    // Data the database will never take: given up, so Meta isn't asked for it for hours.
    const bad = Object.assign(new Error('invalid byte sequence'), { code: '22021' });
    t.conversations.saveChannelMessage.mockRejectedValueOnce(bad).mockRejectedValueOnce(bad);
    await Promise.all([
      t.service.handleWebhook(inbound({ mid: 'm2', text: 'погане' })),
      t.service.handleWebhook(inbound({ mid: 'm3', text: 'Ще питання' })),
    ]);
    await t.settle();
    expect(t.conversations.saveChannelMessage.mock.calls.map((c) => c[4])).toEqual(['m1', 'm1', 'm2', 'm2', 'm3']);
    expect(t.timerArms()).toBe(2);
  });

  it('copies a photo before arming the timer, and pushes the timer out for each message of a burst', async () => {
    const t = setup();
    await t.service.handleWebhook(inbound({ mid: 'p1', attachments: [{ type: 'image', payload: { url: 'https://cdn/p.jpg' } }] }));
    await t.service.handleWebhook(inbound({ mid: 'm2', text: 'Є таке в L?' }));
    await t.settle();

    const [photoCall, textCall] = t.conversations.saveChannelMessage.mock.calls;
    expect(photoCall[3]).toBe('');
    expect(photoCall[5]).toEqual([{ type: 'customer_photo', mediaId: 'https://cdn/p.jpg' }]);
    expect(textCall[3]).toBe('Є таке в L?');
    expect(t.media.attachmentFor).toHaveBeenCalledWith('t1', { type: 'customer_photo', mediaId: 'https://cdn/p.jpg' });
    const order = t.queries.map((q) => q.sql);
    const copied = order.findIndex((sql) => sql.includes('UPDATE messages SET attachments'));
    expect(copied).toBeGreaterThan(-1);
    expect(copied).toBeLessThan(order.findIndex((sql) => sql.includes('SET reply_due_at = now() + make_interval')));
    expect(t.timerArms()).toBe(2);
  });

  it('records every kind of attachment, resolves a quote-reply, and ignores a bare heart', async () => {
    const t = setup();
    await t.service.handleWebhook(inbound({ mid: 'q1', text: 'а ця?', reply_to: { mid: 'bot-mid' } }));
    await t.service.handleWebhook(inbound({ mid: 's1', text: 'є в M?', reply_to: { story: { id: 'story-9' } } }));
    await t.service.handleWebhook(
      inbound({ mid: 'v1', attachments: [{ type: 'video', payload: { url: 'https://cdn/v.mp4' } }, { type: 'ig_reel', payload: { reel_video_id: 'r1' } }] }),
    );
    await t.service.handleWebhook(inbound({ mid: 'h1', attachments: [{ type: 'like_heart' }] }));
    await t.settle();

    const attachments = t.conversations.saveChannelMessage.mock.calls.map((c) => c[5]);
    expect(attachments).toEqual([
      [{ type: 'quoted_message', mediaId: 'bot-mid', quotedText: 'Сорочка льон — 3300 грн' }],
      [{ type: 'story_reply', mediaId: 'story-9' }],
      [
        { type: 'customer_video', mediaId: 'https://cdn/v.mp4' },
        { type: 'post_share', mediaId: 'r1', reel: true },
      ],
    ]);
  });

  it("keeps the link and caption of a story, post or reel, and starts copying it once the message is saved", async () => {
    const t = setup();
    await t.service.handleWebhook(
      inbound({ mid: 's1', text: 'є в M?', reply_to: { story: { id: 'story-9', url: 'https://cdn/story.mp4' } } }),
    );
    await t.service.handleWebhook(
      inbound({
        mid: 'p1',
        attachments: [
          { type: 'ig_post', payload: { ig_post_media_id: 'post-1', url: 'https://cdn/post.jpg', title: ' Сукня льон, арт. LV-2933 ' } },
          { type: 'ig_reel', payload: { reel_video_id: 'reel-1', url: 'https://cdn/reel.mp4', title: 'Нова колекція' } },
          { type: 'share', payload: { url: 'https://cdn/shared.jpg' } },
        ],
      }),
    );
    await t.settle();

    const [story, posts] = t.conversations.saveChannelMessage.mock.calls.map((c) => c[5]);
    expect(story).toEqual([{ type: 'story_reply', mediaId: 'story-9', sourceUrl: 'https://cdn/story.mp4' }]);
    expect(posts).toEqual([
      { type: 'post_share', mediaId: 'post-1', sourceUrl: 'https://cdn/post.jpg', caption: 'Сукня льон, арт. LV-2933' },
      { type: 'post_share', mediaId: 'reel-1', sourceUrl: 'https://cdn/reel.mp4', caption: 'Нова колекція', reel: true },
      // No media id: the link stands in for it.
      { type: 'post_share', mediaId: 'https://cdn/shared.jpg', sourceUrl: 'https://cdn/shared.jpg' },
    ]);
    expect(t.contentMedia.startForMessage).toHaveBeenCalledWith('t1', 'conv1', 'row-s1', story);
    expect(t.contentMedia.startForMessage).toHaveBeenCalledWith('t1', 'conv1', 'row-p1', posts);
    // Copying doesn't hold up the reply timer: the turn waits for it.
    expect(t.timerArms()).toBe(2);
  });

  it("writes a photo's copy into its own place in the list, so a story's copy written meanwhile stays", async () => {
    const t = setup();
    await t.service.handleWebhook(
      inbound({
        mid: 'sp1',
        reply_to: { story: { id: 'story-9', url: 'https://cdn/story.jpg' } },
        attachments: [{ type: 'image', payload: { url: 'https://cdn/p.jpg' } }],
      }),
    );
    await t.settle();

    const writes = t.queries.filter((q) => q.sql.includes('UPDATE messages SET attachments'));
    expect(writes).toHaveLength(1);
    expect(writes[0].sql).toMatch(/jsonb_set\(attachments, ARRAY\[\$2::text\], \$3::jsonb\)/);
    expect(writes[0].params).toEqual([
      'row-sp1',
      '1',
      JSON.stringify({ type: 'customer_photo', mediaId: 'https://cdn/p.jpg', url: '/uploads/customer-media/t1/copy.jpg' }),
    ]);
    // The story is being copied meanwhile, into place 0.
    expect(t.contentMedia.startForMessage).toHaveBeenCalledWith('t1', 'conv1', 'row-sp1', [
      { type: 'story_reply', mediaId: 'story-9', sourceUrl: 'https://cdn/story.jpg' },
      { type: 'customer_photo', mediaId: 'https://cdn/p.jpg' },
    ]);
  });

  it("doesn't copy content again for a redelivered message", async () => {
    const t = setup();
    const story = inbound({ mid: 's1', reply_to: { story: { id: 'story-9', url: 'https://cdn/story.jpg' } } });
    await t.service.handleWebhook(story);
    await t.service.handleWebhook(story);
    await t.settle();
    expect(t.contentMedia.startForMessage).toHaveBeenCalledTimes(1);
  });

  it("waits the agency's own reply delay after a message; a shop, and an agency without one, wait the global 5 s", async () => {
    const delayOf = async (opts: Parameters<typeof setup>[0]) => {
      const t = setup(opts);
      await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
      await t.settle();
      return t.queries.find((q) => q.sql.includes('SET reply_due_at = now() + make_interval'))?.params;
    };
    expect(await delayOf({ profile: 'agency', agencyConfig: { engagement: { neverAnswer: [], replyDelaySeconds: 45 } } })).toEqual(['conv1', 45]);
    expect(await delayOf({ profile: 'agency', agencyConfig: { engagement: { neverAnswer: [] } } })).toEqual(['conv1', 5]);
    // Read without parsing the rest, but never outside 5–300 seconds.
    expect(await delayOf({ profile: 'agency', agencyConfig: { engagement: { replyDelaySeconds: 3600 } } })).toEqual(['conv1', 5]);
    expect(await delayOf({ profile: 'shop', agencyConfig: { engagement: { replyDelaySeconds: 45 } } })).toEqual(['conv1', 5]);
  });

  it('answers an active agency store some minutes after the first unanswered message, drawn from its range (stage 6)', async () => {
    const range = { engagement: { neverAnswer: [], replyDelaySeconds: 45, replyDelayMinutes: { min: 2, max: 15 } } };
    const armOf = async (opts: Parameters<typeof setup>[0]) => {
      const t = setup(opts);
      await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
      await t.settle();
      return t.queries.find((q) => q.sql.includes('SET reply_due_at'));
    };
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const armed = await armOf({ profile: 'agency', agencyConfig: range });
      // 2 minutes + half of the 13-minute span, to the second; the short wait is the store's own 45 s.
      expect(armed?.params).toEqual(['conv1', 45, 510]);
      // The first message without a reply sets the time; a later one only keeps the short wait after it.
      // A message that arrives while the reply is being written (no timer, the turn holds the conversation) is a
      // later one too: it doesn't draw the delay again.
      const sql = armed?.sql.replace(/\s+/g, ' ');
      expect(sql).toContain('WHEN reply_due_at IS NULL AND (processing_until IS NULL OR processing_until <= now()) THEN now() + make_interval(secs => $3)');
      expect(sql).toContain('ELSE greatest(COALESCE(reply_due_at, now()), now() + make_interval(secs => $2))');

      // Only an active agency store: a learning draft, a shop and a range that doesn't hold wait the short delay.
      const plain = 'SET reply_due_at = now() + make_interval';
      expect((await armOf({ profile: 'agency', agencyConfig: range, operatingMode: 'learning' }))?.sql).toContain(plain);
      expect((await armOf({ profile: 'shop', agencyConfig: range }))?.sql).toContain(plain);
      const broken = { engagement: { replyDelayMinutes: { min: 20, max: 5 } } };
      expect((await armOf({ profile: 'agency', agencyConfig: broken }))?.params).toEqual(['conv1', 5]);
    } finally {
      random.mockRestore();
    }
  });

  it('skips a message to an Instagram account no store has connected', async () => {
    const t = setup();
    await t.service.handleWebhook({
      object: 'instagram',
      entry: [{ id: 'other', messaging: [{ sender: { id: CUSTOMER }, recipient: { id: 'other' }, timestamp: 1, message: { mid: 'x', text: 'hi' } }] }],
    } as never);
    await t.settle();
    expect(t.conversations.saveChannelMessage).not.toHaveBeenCalled();
  });
});

describe('InstagramService answering', () => {
  it('runs the turn live and sends the messages in order, photos before the text they go with', async () => {
    const t = setup();
    await t.answer();

    expect(t.runner.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live', source: 'instagram', supersede: true }));
    const sends = [
      ...t.sender.sendText.mock.invocationCallOrder.map((n, i) => ({ n, what: t.sender.sendText.mock.calls[i][2] })),
      ...t.sender.sendImages.mock.invocationCallOrder.map((n, i) => ({ n, what: t.sender.sendImages.mock.calls[i][2] })),
    ].sort((a, b) => a.n - b.n);
    // The welcome line has no photos (an empty list sends nothing); the reply's photos go before its text.
    expect(sends.map((s) => s.what)).toEqual([[], 'Вітаю, з вами AI-асистент', ['/uploads/a.jpg'], 'Так, є в L — 3300 грн.']);
    const delivered = t.queries.filter((q) => q.sql.includes("delivery_status = 'sent'")).map((q) => q.params[0]);
    expect(delivered).toEqual(['m-welcome', 'm-reply']);
  });

  it('re-runs a superseded turn once, and the re-run sends whatever it writes', async () => {
    const t = setup({ run: runResult({ status: 'superseded', messages: [] }) });
    await t.answer();
    expect(t.queries.some((q) => q.sql.includes('SET reply_rerun = true'))).toBe(true);

    const rerun = setup();
    await rerun.answer({ reply_rerun: true });
    expect(rerun.runner.run).toHaveBeenCalledWith(expect.objectContaining({ supersede: false }));
    expect(rerun.queries.some((q) => q.sql.includes('SET reply_rerun = false'))).toBe(true);
  });

  it('tries again shortly when another run holds the conversation', async () => {
    const t = setup({ run: runResult({ status: 'busy', messages: [] }) });
    await t.answer();
    expect(t.queries.some((q) => q.sql.includes('SET reply_due_at = COALESCE(reply_due_at'))).toBe(true);
    expect(t.sender.sendText).not.toHaveBeenCalled();
  });

  it('marks undelivered messages failed and hands the conversation to a manager', async () => {
    const t = setup({ sendFails: true });
    await t.answer();

    const failed = t.queries.find((q) => q.sql.includes("delivery_status = 'failed'"));
    expect(failed?.params[0]).toEqual(['m-reply']);
    expect(t.conversations.escalate).toHaveBeenCalledWith('conv1', 'send_failed');
    expect(t.handoffNotices.send).toHaveBeenCalledWith(expect.objectContaining({ reason: 'send_failed' }));
  });

  it('sends nothing once the store is paused («/stop»): the messages are marked failed and nobody is alarmed', async () => {
    const t = setup({ pausedFromCheck: 1 });
    await t.answer();
    expect(t.sender.sendText).toHaveBeenCalledTimes(1);
    const failed = t.queries.find((q) => q.sql.includes("delivery_status = 'failed'"));
    expect(failed?.params[0]).toEqual(['m-welcome', 'm-reply']);
    expect(t.queries.some((q) => q.sql.includes("delivery_status = 'sent'"))).toBe(false);
    expect(t.conversations.escalate).not.toHaveBeenCalled();
    expect(t.handoffNotices.send).not.toHaveBeenCalled();
  });

  it('stops a reply already on its way: what went out stays sent, the rest is marked failed', async () => {
    const t = setup({ pausedFromCheck: 2 });
    await t.answer();
    const sent = t.queries.filter((q) => q.sql.includes("delivery_status = 'sent'")).map((q) => q.params[0]);
    expect(sent).toEqual(['m-welcome']);
    expect(t.queries.find((q) => q.sql.includes("delivery_status = 'failed'"))?.params[0]).toEqual(['m-reply']);
    expect(t.handoffNotices.send).not.toHaveBeenCalled();

    // A split text the contact got the start of stays in the history as sent.
    const part = setup({ pausedFromCheck: 2, partsOutWhenStopped: 1 });
    await part.answer();
    expect(part.queries.filter((q) => q.sql.includes("delivery_status = 'sent'")).map((q) => q.params[0])).toEqual(['m-welcome', 'm-reply']);
    expect(part.queries.some((q) => q.sql.includes("delivery_status = 'failed'"))).toBe(false);
  });

  it("sends from an Instagram Login connection on graph.instagram.com, a Unified one on graph.facebook.com", async () => {
    const ig = setup({ loginMethod: 'instagram' });
    await ig.answer();
    expect(ig.sender.sendText.mock.calls[0][0]).toEqual({ igAccountId: SHOP, token: 'token', api: 'https://graph.instagram.com/v27.0' });

    const unified = setup();
    await unified.answer();
    expect(unified.sender.sendText.mock.calls[0][0]).toMatchObject({ api: 'https://graph.facebook.com/v27.0' });
  });

  it('marks the message as owed a reply, and clears that once the turn has ended, whatever it decided', async () => {
    const t = setup();
    await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
    await t.settle();
    expect(t.conversations.saveChannelMessage.mock.calls[0][6]).toEqual({ owesReply: true });

    const ends: Array<Parameters<typeof setup>[0]> = [
      {},
      { run: runResult({ status: 'silent', messages: [] }) },
      { run: runResult({ status: 'skipped', skipReason: 'human_in_control', messages: [] }) },
      { run: runResult({ status: 'busy', messages: [] }) },
      { run: runResult({ status: 'superseded', messages: [] }) },
      { sendFails: true },
      { operatingMode: 'learning' },
      { operatingMode: 'hybrid', profile: 'agency', nextStep: { do: 'idle' } },
      { operatingMode: 'hybrid', profile: 'agency', run: runResult({ status: 'drafted', messages: [] }) },
    ];
    for (const end of ends) {
      const u = setup(end);
      await u.answer();
      expect(u.recovery.settled.mock.calls).toEqual([['conv1', OWED]]);
    }
  });

  it('once a minute hands a reply that was cut off before its send to a manager, and goes on when one fails', async () => {
    const t = setup();
    t.recovery.unsent.mockResolvedValueOnce([
      { id: 'conv1', tenant_id: 't1', customer_id: 'cust1', text: 'Перша' },
      { id: 'conv2', tenant_id: 't1', customer_id: 'cust1', text: 'Монтаж від 300 $' },
    ]);
    t.conversations.escalate.mockRejectedValueOnce(new Error('db'));
    const inner = t.service as unknown as { poll: () => Promise<void> };
    await inner.poll();
    await inner.poll();

    expect(t.recovery.rearm).toHaveBeenCalledTimes(1);
    expect(t.recovery.unsent).toHaveBeenCalledTimes(1);
    expect(t.conversations.escalate.mock.calls).toEqual([['conv1', 'send_failed'], ['conv2', 'send_failed']]);
    expect(t.handoffNotices.send).toHaveBeenCalledTimes(1);
    expect(t.handoffNotices.send).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv2', summary: expect.stringContaining('могла не дійти в Instagram') }),
    );
  });

  it('leaves the reply owed when the turn itself broke', async () => {
    const t = setup();
    t.runner.run.mockRejectedValue(new Error('Connection terminated'));
    await t.answer();
    expect(t.recovery.settled).not.toHaveBeenCalled();
  });

  it('runs a learning-mode store as a dry run and sends nothing', async () => {
    const t = setup({ operatingMode: 'learning' });
    await t.answer();
    expect(t.runner.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'dry_run', source: 'instagram_dry_run', supersede: false }),
    );
    expect(t.learning.recordBotAnalysis).toHaveBeenCalledWith('conv1', expect.objectContaining({ botReply: 'Так, є в L — 3300 грн.' }));
    expect(t.sender.sendText).not.toHaveBeenCalled();
  });
});

describe('InstagramService stopping (a deploy)', () => {
  /** The service with one conversation due and a turn that ends when `finish` is called. */
  function dueTurn() {
    const due = { id: 'conv1', tenant_id: 't1', customer_id: 'cust1', channel_account_id: SHOP, reply_rerun: false, owed_since: OWED };
    const t = setup({ onQuery: (sql) => (sql.includes('FOR UPDATE SKIP LOCKED') ? [due] : undefined) });
    let finish: () => void = () => undefined;
    t.runner.run.mockImplementation(() => new Promise((resolve) => (finish = () => resolve(runResult()))));
    const inner = t.service as unknown as { answerDue: () => Promise<void> };
    const claims = () => t.queries.filter((q) => q.sql.includes('FOR UPDATE SKIP LOCKED')).length;
    return { t, inner, claims, finish: () => finish() };
  }
  const tick = () => new Promise((r) => setImmediate(r));

  it('finishes and sends the reply being written, begins no other, and still saves what comes in', async () => {
    const { t, inner, claims, finish } = dueTurn();
    await inner.answerDue();
    await tick();
    t.service.onModuleDestroy();

    let stopped = false;
    const stop = t.service.beforeApplicationShutdown().then(() => (stopped = true));
    await inner.answerDue();
    expect(claims()).toBe(1);
    await t.service.handleWebhook(inbound({ mid: 'late', text: 'Ще питання' }));
    await t.settle();
    expect(t.timerArms()).toBe(1);
    await tick();
    expect(stopped).toBe(false);

    finish();
    await stop;
    expect(t.sender.sendText).toHaveBeenCalledTimes(2);
  });

  it("doesn't wait for ever, nor at all when nothing is under way", async () => {
    await setup().service.beforeApplicationShutdown();

    const { t, inner } = dueTurn();
    await inner.answerDue();
    await tick();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const stop = t.service.beforeApplicationShutdown();
      await jest.advanceTimersByTimeAsync(100_000);
      await stop;
      expect(t.sender.sendText).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('InstagramService echoes', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const handle = async (t: ReturnType<typeof setup>, payload: unknown) => {
    await t.service.handleWebhook(payload as never);
    await jest.advanceTimersByTimeAsync(5000);
  };

  it("ignores the echo of a message we sent, by id or by either app's id", async () => {
    const t = setup({ ownMids: ['ours'] });
    await handle(t, echo({ mid: 'ours', text: 'Так, є в L.' }));
    await handle(t, echo({ mid: 'unknown', text: 'Щось', app_id: 777 }));
    await handle(t, echo({ mid: 'unknown-2', text: 'Ще щось', app_id: 888 }));
    expect(t.conversations.takeover).not.toHaveBeenCalled();
    expect(t.conversations.saveChannelMessage).not.toHaveBeenCalled();
  });

  it('recognises our echo that arrives before the send response, by text or on the recheck', async () => {
    const byText = setup({ recentBotTexts: ['Так, є в L — 3300 грн.'] });
    await handle(byText, echo({ mid: 'early', text: 'Так, є в L — 3300 грн.' }));
    expect(byText.conversations.takeover).not.toHaveBeenCalled();

    const byRecheck = setup({ ownAfterRecheck: ['image-echo'] });
    await handle(byRecheck, echo({ mid: 'image-echo', attachments: [{ type: 'image', payload: { url: 'https://cdn/x.jpg' } }] }));
    expect(byRecheck.conversations.takeover).not.toHaveBeenCalled();
  });

  it("takes an image-only echo right after an album as ours, but not a manager's text", async () => {
    const photos = { attachments: [{ type: 'image', payload: { url: 'https://cdn/x.jpg' } }] };
    const afterAlbum = setup({ albumSent: true });
    await handle(afterAlbum, echo({ mid: 'album-photo-2', ...photos }));
    expect(afterAlbum.conversations.takeover).not.toHaveBeenCalled();
    expect(afterAlbum.sender.sentAlbumRecently).toHaveBeenCalledWith('conv1');

    const managerText = setup({ albumSent: true });
    await handle(managerText, echo({ mid: 'manager-2', text: 'Це Оля, менеджер' }));
    expect(managerText.conversations.takeover).toHaveBeenCalled();

    const noAlbum = setup();
    await handle(noAlbum, echo({ mid: 'manager-photo', ...photos }));
    expect(noAlbum.conversations.takeover).toHaveBeenCalled();
  });

  it("treats any other echo as a manager writing, and pauses the bot", async () => {
    const t = setup();
    await handle(t, echo({ mid: 'manager-1', text: 'Добрий день, це Оля, менеджер' }));

    expect(t.conversations.saveChannelMessage).toHaveBeenCalledWith(
      'conv1',
      't1',
      MessageRole.Manager,
      'Добрий день, це Оля, менеджер',
      'manager-1',
      null,
    );
    expect(t.conversations.takeover).toHaveBeenCalledWith('conv1', null, 'auto_detected');
  });

  const pauseOf = (t: ReturnType<typeof setup>) =>
    jest.spyOn(t.service as unknown as { setAutoResumeDeadline: (id: string, ms: number) => Promise<void> }, 'setAutoResumeDeadline');

  it("pauses a shop's agent 30 minutes after a manager's message, and asks nothing", async () => {
    const t = setup();
    const pause = pauseOf(t);
    await handle(t, echo({ mid: 'manager-shop', text: 'Це Оля' }));

    expect(t.engagement.managerReplied).not.toHaveBeenCalled();
    expect(pause).toHaveBeenCalledWith('conv1', 30 * 60 * 1000);
  });

  it("gives an agency store its own pause after a manager's message, from the engagement service", async () => {
    const t = setup({ profile: 'agency', operatingMode: 'learning' });
    const pause = pauseOf(t);
    await handle(t, echo({ mid: 'manager-agency', text: 'Добрий день, це Оля з агенції' }));

    expect(t.engagement.managerReplied).toHaveBeenCalledWith({
      tenantId: 't1',
      conversationId: 'conv1',
      customerId: 'cust1',
      settings: expect.objectContaining({ profile: 'agency', operatingMode: 'learning' }),
    });
    expect(t.conversations.takeover).toHaveBeenCalledWith('conv1', null, 'auto_detected');
    expect(pause).toHaveBeenCalledWith('conv1', 6 * 60 * 60 * 1000);
    expect(t.conversationRepo.update).toHaveBeenCalledWith('conv1', { autoResumeAt: expect.any(Date) });
  });

  it("closes the agency agent's open question to the team in that chat: the manager has it now (3c)", async () => {
    const agency = setup({ profile: 'agency' });
    await handle(agency, echo({ mid: 'manager-team', text: 'Добрий день, це Оля з агенції' }));
    expect(agency.teamQuestions.managerWrote).toHaveBeenCalledWith('t1', 'conv1');

    // A shop has no questions to the team: nothing is looked up.
    const shop = setup();
    await handle(shop, echo({ mid: 'manager-shop-2', text: 'Це Оля' }));
    expect(shop.teamQuestions.managerWrote).not.toHaveBeenCalled();

    // A failure there never stops the pause.
    const failing = setup({ profile: 'agency' });
    failing.teamQuestions.managerWrote.mockRejectedValueOnce(new Error('db down'));
    const pause = pauseOf(failing);
    await handle(failing, echo({ mid: 'manager-team-2', text: 'Це Оля' }));
    expect(pause).toHaveBeenCalledWith('conv1', 6 * 60 * 60 * 1000);
  });

  it("keeps the account's own story mention of the contact, but pauses nothing and closes nothing", async () => {
    const t = setup({ profile: 'agency', operatingMode: 'hybrid' });
    const pause = pauseOf(t);
    await handle(t, echo({ mid: 'store-mention', attachments: [{ type: 'story_mention', payload: { url: 'https://cdn/s.jpg' } }] }));

    expect(t.conversations.saveChannelMessage).toHaveBeenCalledWith('conv1', 't1', MessageRole.Manager, '', 'store-mention', [
      { type: 'story_mention', mediaId: 'https://cdn/s.jpg' },
    ]);
    expect(t.conversations.takeover).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
    expect(t.engagement.managerReplied).not.toHaveBeenCalled();
    expect(t.teamQuestions.managerWrote).not.toHaveBeenCalled();
    expect(t.replyDrafts.managerWrote).not.toHaveBeenCalled();

    // With words, it is a manager writing.
    const withText = setup({ profile: 'agency' });
    await handle(withText, echo({ mid: 'store-mention-2', text: 'Дякуємо!', attachments: [{ type: 'story_mention', payload: { url: 'https://cdn/s.jpg' } }] }));
    expect(withText.conversations.takeover).toHaveBeenCalled();
  });

  it('drops a reminder not yet sent in that chat: the manager has it (stage 7)', async () => {
    const agency = setup({ profile: 'agency' });
    await handle(agency, echo({ mid: 'manager-reminder', text: 'Добрий день, це Оля з агенції' }));
    expect(agency.followUps.managerWrote).toHaveBeenCalledWith('t1', 'conv1');

    const shop = setup();
    await handle(shop, echo({ mid: 'manager-shop-4', text: 'Це Оля' }));
    expect(shop.followUps.managerWrote).not.toHaveBeenCalled();
  });

  it('drops a reply held for approval in that chat: the manager answered themselves (stage 6)', async () => {
    const agency = setup({ profile: 'agency', operatingMode: 'hybrid' });
    await handle(agency, echo({ mid: 'manager-hybrid', text: 'Добрий день, це Оля з агенції' }));
    expect(agency.replyDrafts.managerWrote).toHaveBeenCalledWith('t1', 'conv1');

    const shop = setup();
    await handle(shop, echo({ mid: 'manager-shop-3', text: 'Це Оля' }));
    expect(shop.replyDrafts.managerWrote).not.toHaveBeenCalled();
  });
});

describe('InstagramService webhook signature', () => {
  const body = Buffer.from(JSON.stringify({ object: 'instagram', entry: [] }));
  const sign = (secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

  it("accepts a delivery signed with either app's secret: the Meta app's (Unified Login) or the Instagram app's", () => {
    const { service } = setup();
    expect(service.verifySignature(body, sign('meta-secret'))).toBe(true);
    expect(service.verifySignature(body, sign('ig-secret'))).toBe(true);
    expect(service.verifySignature(body, sign('someone-else'))).toBe(false);
    expect(service.verifySignature(body, 'sha256=short')).toBe(false);
  });
});

describe('InstagramService: hybrid mode, replies wait for the team (stage 6)', () => {
  const HYBRID = { profile: 'agency', operatingMode: 'hybrid' } as const;
  const drafted = runResult({ status: 'drafted', messages: [] });

  it('runs the turn held: its reply becomes a draft and nothing is sent', async () => {
    const t = setup({ ...HYBRID, run: drafted });
    await t.answer();
    expect(t.replyDrafts.next).toHaveBeenCalledWith('t1', 'conv1');
    expect(t.runner.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live', source: 'instagram', hold: true, supersede: true }));
    expect(t.runner.run.mock.calls[0][0]).not.toHaveProperty('revise');
    expect(t.sender.sendText).not.toHaveBeenCalled();
  });

  it('leaves a waiting draft alone, and comes back for an approved one when it is due', async () => {
    const idle = setup({ ...HYBRID, nextStep: { do: 'idle' } });
    await idle.answer();
    expect(idle.runner.run).not.toHaveBeenCalled();
    expect(idle.runner.sendDraft).not.toHaveBeenCalled();

    const until = new Date('2026-12-10T12:07:00Z');
    const wait = setup({ ...HYBRID, nextStep: { do: 'wait', until } });
    await wait.answer();
    const armed = wait.queries.find((q) => q.sql.includes('SET reply_due_at = COALESCE(reply_due_at, $2::timestamptz)'));
    expect(armed?.params).toEqual(['conv1', until]);
    expect(wait.runner.run).not.toHaveBeenCalled();
  });

  it('sends an approved draft through the runner, then tells the drafts how the delivery went', async () => {
    const t = setup({ ...HYBRID, nextStep: { do: 'send', draftId: 'd1' } });
    await t.answer();
    expect(t.runner.sendDraft).toHaveBeenCalledWith({ tenantId: 't1', conversationId: 'conv1', draftId: 'd1', source: 'instagram' });
    expect(t.runner.run).not.toHaveBeenCalled();
    expect(t.sender.sendText).toHaveBeenCalled();
    expect(t.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'sent');

    const failed = setup({ ...HYBRID, nextStep: { do: 'send', draftId: 'd1' }, sendFails: true });
    await failed.answer();
    expect(failed.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'failed');

    const stopped = setup({ ...HYBRID, nextStep: { do: 'send', draftId: 'd1' }, pausedFromCheck: 1 });
    await stopped.answer();
    expect(stopped.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'paused');

    // The pause landed after the first message had gone: the card mustn't say nothing was sent.
    const partly = setup({ ...HYBRID, nextStep: { do: 'send', draftId: 'd1' }, pausedFromCheck: 2 });
    await partly.answer();
    expect(partly.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'partly');
  });

  it('sends nothing when the runner settled the draft itself, and retries when the conversation is busy', async () => {
    const gone = setup({ ...HYBRID, nextStep: { do: 'send', draftId: 'd1' }, sendDraft: runResult({ status: 'skipped', messages: [] }) });
    await gone.answer();
    expect(gone.sender.sendText).not.toHaveBeenCalled();
    expect(gone.replyDrafts.delivered).not.toHaveBeenCalled();

    const busy = setup({ ...HYBRID, nextStep: { do: 'send', draftId: 'd1' }, sendDraft: runResult({ status: 'busy', messages: [] }) });
    await busy.answer();
    expect(busy.queries.some((q) => q.sql.includes('SET reply_due_at = COALESCE(reply_due_at, now() + make_interval'))).toBe(true);
  });

  it("runs the rework the team asked for, and says on its card when it ended without a reply", async () => {
    const t = setup({ ...HYBRID, nextStep: { do: 'revise', draftId: 'd0' }, run: drafted });
    await t.answer();
    expect(t.runner.run).toHaveBeenCalledWith(expect.objectContaining({ hold: true, revise: { draftId: 'd0' } }));
    expect(t.replyDrafts.reworkEnded).not.toHaveBeenCalled();

    const asked = setup({ ...HYBRID, nextStep: { do: 'revise', draftId: 'd0' }, run: runResult({ status: 'silent', silentReason: 'waiting_for_team', messages: [] }) });
    await asked.answer();
    expect(asked.replyDrafts.reworkEnded).toHaveBeenCalledWith('t1', 'd0', 'question');
    const silent = setup({ ...HYBRID, nextStep: { do: 'revise', draftId: 'd0' }, run: runResult({ status: 'silent', silentReason: 'team', messages: [] }) });
    await silent.answer();
    expect(silent.replyDrafts.reworkEnded).toHaveBeenCalledWith('t1', 'd0', 'silence');
    const handed = setup({ ...HYBRID, nextStep: { do: 'revise', draftId: 'd0' }, run: runResult({ status: 'handed_off', messages: [] }) });
    await handed.answer();
    expect(handed.replyDrafts.reworkEnded).toHaveBeenCalledWith('t1', 'd0', 'handoff');
  });

  it("closes a draft whose rework was turned down, so it doesn't wait for a turn that never runs", async () => {
    const cases: Array<[string, string]> = [
      ['human_in_control', 'manager'],
      ['paused', 'paused'],
      ['subscription_inactive', 'mode'],
    ];
    for (const [skipReason, reason] of cases) {
      const t = setup({ ...HYBRID, nextStep: { do: 'revise', draftId: 'd0' }, run: runResult({ status: 'skipped', skipReason: skipReason as never, messages: [] }) });
      await t.answer();
      expect(t.replyDrafts.cancel).toHaveBeenCalledWith('t1', 'd0', reason);
    }
    // The draft is already gone, or an ordinary turn was skipped: nothing to close.
    const gone = setup({ ...HYBRID, nextStep: { do: 'revise', draftId: 'd0' }, run: runResult({ status: 'skipped', skipReason: 'draft_gone', messages: [] }) });
    await gone.answer();
    const plain = setup({ ...HYBRID, run: runResult({ status: 'skipped', skipReason: 'human_in_control', messages: [] }) });
    await plain.answer();
    expect(gone.replyDrafts.cancel).not.toHaveBeenCalled();
    expect(plain.replyDrafts.cancel).not.toHaveBeenCalled();
  });

  it("never sends unapproved for a profile that can't hold replies, whatever the store's mode says", async () => {
    const shop = setup({ profile: 'shop', operatingMode: 'hybrid' });
    await shop.answer();
    expect(shop.runner.run).not.toHaveBeenCalled();
    expect(shop.replyDrafts.next).not.toHaveBeenCalled();
    expect(shop.sender.sendText).not.toHaveBeenCalled();
  });

  it("marks the held draft stale when the contact writes again, and waits 30 s for a burst unless the store set its own", async () => {
    const t = setup(HYBRID);
    await t.service.handleWebhook(inbound({ mid: 'm1', text: 'І ще питання' }));
    await t.settle();
    expect(t.replyDrafts.contactWrote).toHaveBeenCalledWith('t1', 'conv1');
    expect(t.queries.find((q) => q.sql.includes('SET reply_due_at = now() + make_interval'))?.params).toEqual(['conv1', 30]);

    const own = setup({ ...HYBRID, agencyConfig: { engagement: { replyDelaySeconds: 45, replyDelayMinutes: { min: 2, max: 15 } } } });
    await own.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
    await own.settle();
    // The draft is built after the short wait; the 2–15 minutes decide when an approved reply may go.
    expect(own.queries.find((q) => q.sql.includes('SET reply_due_at'))?.params).toEqual(['conv1', 45]);

    const active = setup({ profile: 'agency', operatingMode: 'active' });
    await active.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
    await active.settle();
    expect(active.replyDrafts.contactWrote).not.toHaveBeenCalled();
  });
});


describe('InstagramService: a reminder to a quiet lead (stage 7)', () => {
  it('tells the reminders the contact wrote, for an agency store in any mode, never for a shop', async () => {
    for (const operatingMode of ['active', 'hybrid', 'learning'] as const) {
      const t = setup({ profile: 'agency', operatingMode });
      await t.service.handleWebhook(inbound({ mid: 'm1', text: 'Так, для кав’ярні' }));
      await t.settle();
      expect(t.followUps.contactWrote).toHaveBeenCalledWith('t1', 'cust1');
    }
    const shop = setup();
    await shop.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
    await shop.settle();
    expect(shop.followUps.contactWrote).not.toHaveBeenCalled();

    // A failure there never stops the reply timer.
    const failing = setup({ profile: 'agency' });
    failing.followUps.contactWrote.mockRejectedValueOnce(new Error('db down'));
    await failing.service.handleWebhook(inbound({ mid: 'm1', text: 'Привіт' }));
    await failing.settle();
    expect(failing.queries.some((q) => q.sql.includes('SET reply_due_at'))).toBe(true);
  });
});
