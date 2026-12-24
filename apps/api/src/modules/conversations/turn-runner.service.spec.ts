import type { StagedEffect } from '../agent/agent.types';
import { ConversationStatus } from '@direct-mate/shared';
import { DEFAULT_HANDOFF_ANNOUNCE, TurnMode, TurnRunner } from './turn-runner.service';
import type { AgentTurnResult } from '../agent/agent.types';
import type { LeadBriefView } from '../leads/lead-brief.service';
import type { EngagementDecision } from './engagement/engagement.service';

// The runner with every dependency faked: what's under test is the pipeline
// around the agent — lease, gates, commit-by-mode, message composition.

const SETTINGS = {
  profile: 'shop',
  welcomeLine: 'Вітаю, з вами AI-асистент' as string | null,
  handoffAnnounce: 'Передаю менеджеру.',
  operatingMode: 'active',
  directRead: true,
  directReply: true,
  agencyConfig: null as unknown,
};

const BRIEF: LeadBriefView = {
  id: 'b1',
  conversationId: 'c1',
  kind: 'client',
  status: 'submitted',
  services: ['tiktok'],
  answers: { niche: 'кавʼярня' },
  referral: false,
  contact: { telegram: '@olena_cafe', phone: null, name: null, instagramOk: false },
  preferredCallTime: null,
  summary: null,
  detailsSent: [],
  submittedAt: new Date('2026-12-01T10:00:00Z'),
};

function agentResult(over: Partial<AgentTurnResult> = {}): AgentTurnResult {
  return {
    reply: 'Сорочка льон — 3300 грн.',
    effects: [],
    handoff: null,
    attempts: [{ text: 'Сорочка льон — 3300 грн.', grounding: [], style: [] }],
    steps: [],
    model: 'mock',
    usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
    durationMs: 1,
    ...over,
  };
}

function setup(opts: {
  subscriptionActive?: boolean;
  trialHasRoom?: boolean;
  leaseFree?: boolean;
  botReplied?: boolean;
  status?: ConversationStatus;
  settings?: Partial<typeof SETTINGS>;
  agent?: AgentTurnResult | Error;
  placeOrder?: { ok: true; orderId: string; alreadyPlaced: boolean } | { ok: false; error: string };
  paymentClaim?: boolean;
  messagesLastHour?: number;
  newAttachments?: unknown[];
  history?: unknown[];
  focusMediaId?: string | null;
  focus?: unknown;
  /** `submit`: what committing a brief returns (or throws); `followUp`: a brief whose follow-up ping is claimed. */
  leads?: { submit?: boolean | Error; followUp?: LeadBriefView | null; card?: Array<{ chatId: string; messageId: number }> };
  /** Whether editing the lead card and replying under it reached a chat. */
  cardUpdated?: boolean;
  /** What the engagement rules decide (a profile with `engagement`); answered by the screen unless given. */
  engagement?: EngagementDecision;
  /** Rule 3's answer for the failure path: the agent has a message in the conversation. Defaults to `botReplied`. */
  agentReplied?: boolean;
  /**
   * The team's answers not yet passed on (stage 3c), what recording a question returns (or throws), and what recording
   * a message about a current client returns (or throws, stage 3e).
   */
  team?: {
    unrelayed?: Array<{ id: string; number: number }>;
    ask?: { id: string; number: number; question: string; text: string } | null | Error;
    tell?: { id: string; note: string; text: string } | null | Error;
  };
  /** The store's Telegram chats. */
  chats?: string[];
  /** «/stop» arrived while the turn was running: the store reads as paused when the runner asks again. */
  stoppedMidTurn?: boolean;
  /** The store's mode when the runner asks again before committing (a switch while the turn ran). Default active. */
  modeNow?: string;
  /**
   * Hybrid mode: what keeping a draft returns (`created: null`: the rework's draft is gone), what a rework is given
   * (`revision: null`: no such draft), and the approved draft `sendDraft` claims (none: it is gone).
   */
  drafts?: {
    created?: null;
    revision?: { reply: string; feedback: string[]; round: number; chain?: string[] } | null;
    /** What the team said about earlier drafts in this conversation. */
    earlier?: string[];
    claimed?: { id: string; mode: 'live' | 'demo'; outcome: Record<string, unknown>; approvedBy: string | null; round: number; traceId: string | null };
  };
  /** A reminder the conversation is due (stage 7): what `FollowUpsService.pending` returns. */
  followUp?: { id: string; status: 'due' | 'drafted'; quietSince: Date } | null;
} = {}) {
  const queries: string[] = [];
  const dataSource = {
    query: jest.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('count(*)::int AS n')) return [{ n: opts.messagesLastHour ?? 0 }];
      if (sql.includes('SET processing_until = now()')) return opts.leaseFree === false ? [[], 0] : [[{ id: 'c1' }], 1];
      if (sql.includes('FROM conversations')) {
        return [{ id: 'c1', tenant_id: 't1', customer_id: 'u1', status: opts.status ?? ConversationStatus.Active }];
      }
      if (sql.includes('FROM messages') && sql.includes('role')) return opts.botReplied ? [{}] : [];
      if (sql.includes('FROM customers')) return [{ full_name: 'Іван', username: null }];
      if (sql.includes('SELECT operating_mode FROM store_configs')) {
        return [{ operating_mode: opts.stoppedMidTurn ? 'paused' : (opts.modeNow ?? 'active') }];
      }
      return [];
    }),
    getRepository: jest.fn(),
  };
  const saved: Array<{ text: string; payload: unknown }> = [];
  const conversations = {
    saveMessage: jest.fn(async (_c, _t, _d, _r, text: string, _e, payload: unknown) => saved.push({ text, payload })),
    escalate: jest.fn(async () => undefined),
  };
  const agent = {
    runTurn: jest.fn(async (_input: { notes?: string[]; canAskTeam?: boolean }) => {
      if (opts.agent instanceof Error) throw opts.agent;
      return opts.agent ?? agentResult();
    }),
  };
  const drafts = {
    placeOrder: jest.fn(async () => opts.placeOrder ?? { ok: true, orderId: 'o1', alreadyPlaced: false }),
    claimPaymentDetailsSend: jest.fn(async () => opts.paymentClaim ?? true),
  };
  const telegram = {
    notifyHandoff: jest.fn(async (_params: Record<string, unknown>) => undefined),
    notifyNewOrder: jest.fn(async () => undefined),
    notifyLead: jest.fn(async (_params: Record<string, unknown>) => [{ chatId: '111', messageId: 501 }]),
    updateLeadCard: jest.fn(async (..._args: unknown[]) => opts.cardUpdated ?? true),
    leadAddedLine: jest.fn((_params: Record<string, unknown>) => 'ADDED'),
    leadCardMessage: jest.fn((_params: Record<string, unknown>, _opts?: { updatedAt?: string }) => 'CARD'),
    notifyLeadUpdate: jest.fn(async (_params: Record<string, unknown>) => undefined),
    leadUpdateMessage: jest.fn((_params: Record<string, unknown>) => 'ADDITION'),
    notifyLeadWroteAgain: jest.fn(async (_params: Record<string, unknown>, _card?: unknown) => undefined),
    chatIdsFor: jest.fn(async (_tenantId: string) => opts.chats ?? ['111']),
  };
  const teamQuestions = {
    unrelayed: jest.fn(async (_tenantId: string, _conversationId: string) => opts.team?.unrelayed ?? []),
    ask: jest.fn(async (_input: Record<string, unknown>) => {
      if (opts.team?.ask instanceof Error) throw opts.team.ask;
      return opts.team?.ask === undefined ? { id: 'q9', number: 9, question: 'Чи ведемо LinkedIn?', text: '❓ Питання №9' } : opts.team.ask;
    }),
    markRelayed: jest.fn(async (_tenantId: string, _ids: string[]) => undefined),
    tell: jest.fn(async (_input: Record<string, unknown>) => {
      if (opts.team?.tell instanceof Error) throw opts.team.tell;
      return opts.team?.tell === undefined ? { id: 'n1', note: 'Клієнт погодив монтаж.', text: '📌 Клієнт пише' } : opts.team.tell;
    }),
  };
  const leads = {
    submit: jest.fn(async () => {
      if (opts.leads?.submit instanceof Error) throw opts.leads.submit;
      return opts.leads?.submit ?? true;
    }),
    claimNotify: jest.fn(async () => true),
    saveCardMessages: jest.fn(async (..._args: unknown[]) => undefined),
    cardMessages: jest.fn(async (..._args: unknown[]) => opts.leads?.card ?? []),
    byId: jest.fn(async () => BRIEF),
    recordDetailsSent: jest.fn(async () => undefined),
    claimFollowUp: jest.fn(async () => opts.leads?.followUp ?? null),
  };
  const traces = { persistAgentTurn: jest.fn(async () => undefined) };
  const subscriptions = {
    isActive: jest.fn(async () => opts.subscriptionActive ?? true),
    hasRoomForConversation: jest.fn(async () => opts.trialHasRoom ?? true),
    recordConversation: jest.fn(async () => undefined),
  };

  const order: string[] = [];
  const contentMedia = { prepare: jest.fn(async (_t: string, _c: string) => void order.push('prepare')) };
  const voice = { prepare: jest.fn(async (_t: string, _c: string) => void order.push('voice')) };
  const history = {
    buildTurn: jest.fn(async () => {
      order.push('history');
      return {
        history: opts.history ?? [{ role: 'customer', text: 'Скільки коштує сорочка?' }],
        newAttachments: opts.newAttachments ?? [],
        focusMediaId: opts.focusMediaId ?? null,
        focus: opts.focus ?? null,
      };
    }),
  };
  const media = { resolve: jest.fn(async (..._args: unknown[]) => ({ notes: [], messageText: '', productId: null })) };
  const contentLinks = { addPick: jest.fn(async () => true) };
  const contentQuestions = { afterOrder: jest.fn(async () => undefined) };
  const engagement = {
    decide: jest.fn(
      async (_turn: Record<string, unknown>): Promise<EngagementDecision> =>
        opts.engagement ?? { answer: true, rule: 'screen', verdict: 'client' },
    ),
    repliedIn: jest.fn(async (_tenantId: string, _conversationId: string) => opts.agentReplied ?? opts.botReplied ?? false),
    maybeAskTeam: jest.fn(async (_turn: Record<string, unknown>, _decision: EngagementDecision) => false),
    noticeFailure: jest.fn(async (_failure: Record<string, unknown>) => undefined),
  };

  const replyDrafts = {
    create: jest.fn(async (input: Record<string, unknown>) =>
      opts.drafts?.created === null ? null : { id: 'd1', round: input.replacesId ? 1 : 0, card: 'card' },
    ),
    revision: jest.fn(async (_tenantId: string, _draftId: string) =>
      opts.drafts?.revision === null
        ? null
        : (opts.drafts?.revision ?? { reply: 'Перша чернетка', feedback: ['коротше'], round: 0, chain: ['d0'] }),
    ),
    earlierFeedback: jest.fn(async (_tenantId: string, _conversationId: string, _except?: string[]) => opts.drafts?.earlier ?? []),
    claimForSend: jest.fn(async (_tenantId: string, _draftId: string) => opts.drafts?.claimed ?? null),
    delivered: jest.fn(async (_tenantId: string, _draftId: string, _how: string) => undefined),
  };

  const followUps = {
    pending: jest.fn(async (_tenantId: string, _conversationId: string, _revising: boolean) => opts.followUp ?? null),
    settle: jest.fn(async (_id: string, _outcome: Record<string, unknown>) => undefined),
  };

  const runner = new TurnRunner(
    dataSource as never,
    conversations as never,
    traces as never,
    history as never,
    media as never,
    agent as never,
    { load: async () => ({ ...SETTINGS, ...opts.settings }) } as never,
    subscriptions as never,
    drafts as never,
    { triggerExternalSync: jest.fn() } as never,
    telegram as never,
    { get: () => undefined } as never,
    contentMedia as never,
    contentLinks as never,
    contentQuestions as never,
    voice as never,
    leads as never,
    engagement as never,
    teamQuestions as never,
    replyDrafts as never,
    followUps as never,
  );
  const run = (mode: TurnMode = 'demo', extra: Partial<Parameters<TurnRunner['run']>[0]> = {}) =>
    runner.run({ tenantId: 't1', conversationId: 'c1', mode, source: 'simulator_cli', ...extra });
  /** The delivery status each message was saved with. */
  const savedAs = () => (conversations.saveMessage.mock.calls as unknown[][]).map((call) => call[8]);
  const sendDraft = (draftId = 'd1') => runner.sendDraft({ tenantId: 't1', conversationId: 'c1', draftId, source: 'instagram' });
  return { run, sendDraft, queries, saved, savedAs, conversations, agent, drafts, telegram, traces, subscriptions, contentMedia, voice, media, order, contentLinks, contentQuestions, leads, engagement, teamQuestions, replyDrafts, history, followUps };
}

describe('TurnRunner: evidence for content links', () => {
  const pick = { type: 'content_pick' as const, productId: 'p1', color: 'Чорний' };
  const placing = { type: 'place_order' as const, checkoutSessionId: 's1' };

  it('records a pick live, for the content the customer pointed at last', async () => {
    const t = setup({ focusMediaId: 'story-1', agent: agentResult({ effects: [pick] }) });
    await t.run('live');
    expect(t.contentLinks.addPick).toHaveBeenCalledWith('t1', { mediaId: 'story-1' }, { productId: 'p1', color: 'Чорний', conversationId: 'c1' });
  });

  it('records nothing in demo or a dry run, nor without a piece of content', async () => {
    for (const mode of ['demo', 'dry_run'] as const) {
      const t = setup({ focusMediaId: 'story-1', agent: agentResult({ effects: [pick] }) });
      await t.run(mode);
      expect(t.contentLinks.addPick).not.toHaveBeenCalled();
    }
    const none = setup({ focusMediaId: null, agent: agentResult({ effects: [pick] }) });
    await none.run('live');
    expect(none.contentLinks.addPick).not.toHaveBeenCalled();
  });

  it("hands a new live order to the owner questions, and never one that was placed before", async () => {
    const t = setup({ agent: agentResult({ effects: [placing] }) });
    await t.run('live');
    expect(t.contentQuestions.afterOrder).toHaveBeenCalledWith('t1', 'c1', { orderId: 'o1', checkoutSessionId: 's1' });

    const again = setup({ agent: agentResult({ effects: [placing] }), placeOrder: { ok: true, orderId: 'o1', alreadyPlaced: true } });
    await again.run('live');
    expect(again.contentQuestions.afterOrder).not.toHaveBeenCalled();

    const demo = setup({ agent: agentResult({ effects: [placing] }) });
    await demo.run('demo');
    expect(demo.contentQuestions.afterOrder).not.toHaveBeenCalled();
  });
});

describe('TurnRunner', () => {
  it('saves what the Instagram channel sends next as being sent, and marks nothing elsewhere', async () => {
    const live = setup();
    await live.run('live', { source: 'instagram' });
    expect(live.savedAs().length).toBeGreaterThan(0);
    expect(new Set(live.savedAs())).toEqual(new Set(['sending']));

    // The manual reply API returns the reply and nobody sends it; the demo widget and the simulator send nothing.
    for (const [mode, source] of [['live', 'manual_api'], ['demo', 'demo_widget'], ['demo', 'instagram']] as const) {
      const t = setup();
      await t.run(mode, { source: source as never });
      expect(new Set(t.savedAs())).toEqual(new Set([null]));
    }
  });

  it("waits for the images of the stories and posts and the voice transcripts in the new messages before reading the history", async () => {
    const t = setup();
    await t.run();
    expect(t.contentMedia.prepare).toHaveBeenCalledWith('t1', 'c1');
    expect(t.voice.prepare).toHaveBeenCalledWith('t1', 'c1');
    expect(t.order).toEqual(['prepare', 'voice', 'history']);
  });

  it('gives the resolver the copy, caption and flags of a story or post, and only the id of a photo', async () => {
    const story = { type: 'story_reply', mediaId: 's1', sourceUrl: 'https://cdn/s.mp4', url: '/uploads/content-media/t1/s-frames.jpg', image: 'video_frames', caption: 'Сукня' };
    const share = { type: 'post_share', mediaId: 'p9', url: '/uploads/content-media/t1/p.jpg', image: 'picture', foreign: true, reel: true };
    const photo = { type: 'customer_photo', mediaId: 'https://cdn/x.jpg', url: '/uploads/customer-media/t1/x.jpg' };
    const t = setup({ newAttachments: [story, share, photo] });
    await t.run();
    expect(t.media.resolve.mock.calls[0][2]).toEqual([
      { type: 'story_reply', mediaId: 's1', url: story.url, image: 'video_frames', caption: 'Сукня' },
      { type: 'post_share', mediaId: 'p9', url: share.url, image: 'picture', foreign: true, reel: true },
      { type: 'customer_photo', mediaId: 'https://cdn/x.jpg' },
    ]);
    // Read with the history, from the same rows: a copy that lands in between can't make a note point at a missing image.
    expect(t.queries.some((sql) => sql.includes('SELECT attachments FROM messages'))).toBe(false);
  });

  it('gives the manager and the trace the whole last message, so a share with no words still says what it was', async () => {
    const share = '(shared a post, shown in the image)';
    const t = setup({
      history: [{ role: 'customer', text: share, said: '' }],
      agent: agentResult({ reply: null, handoff: { reason: 'lost_context', summaryForManager: null } }),
    });
    await t.run('live');
    expect(t.telegram.notifyHandoff.mock.calls[0][0]).toMatchObject({ lastMessage: share });
    expect(t.media.resolve.mock.calls[0][3]).toBe(share);
    expect(t.traces.persistAgentTurn.mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ inboundMessageText: share })]));
  });

  it('keeps the story from earlier in the conversation in view when the new messages point at nothing', async () => {
    const story = { type: 'story_reply', mediaId: 's1', url: '/uploads/content-media/t1/s.jpg', image: 'picture' };
    const t = setup({ focus: story });
    await t.run();
    expect(t.media.resolve.mock.calls[0][2]).toEqual([{ ...story, earlier: true }]);

    // A new photo or story is what the customer means now: the earlier one isn't added.
    const photo = { type: 'customer_photo', mediaId: 'https://cdn/x.jpg' };
    const fresh = setup({ focus: story, newAttachments: [photo] });
    await fresh.run();
    expect(fresh.media.resolve.mock.calls[0][2]).toEqual([photo]);
  });

  it("takes a reference the caller passed from its saved message, which carries the copy", async () => {
    const story = { type: 'story_reply', mediaId: 's1', url: '/uploads/content-media/t1/s.jpg', image: 'picture' };
    const t = setup({ newAttachments: [story] });
    await t.run('demo', { mediaReference: { type: 'story_reply', mediaId: 's1' } });
    expect(t.media.resolve.mock.calls[0][2]).toEqual([story]);

    const other = setup({ newAttachments: [story] });
    await other.run('demo', { mediaReference: { type: 'post_reply', mediaId: 'p1' } });
    expect(other.media.resolve.mock.calls[0][2]).toEqual([{ type: 'post_reply', mediaId: 'p1' }]);
  });

  it('leaves a conversation alone while another run holds its lease', async () => {
    const t = setup({ leaseFree: false });
    expect((await t.run()).status).toBe('busy');
    expect(t.agent.runTurn).not.toHaveBeenCalled();
  });

  it('skips a paused store and a conversation a manager has taken over, except in dry run', async () => {
    expect((await setup({ settings: { operatingMode: 'paused' } }).run()).skipReason).toBe('paused');
    expect((await setup({ status: ConversationStatus.HumanInControl }).run()).skipReason).toBe('human_in_control');
    expect((await setup({ status: ConversationStatus.HumanInControl }).run('dry_run')).status).toBe('replied');
  });

  it('drops a turn that was running when the store was paused («/stop»): nothing saved, committed or sent', async () => {
    const t = setup({ stoppedMidTurn: true });
    const result = await t.run('live');
    expect(result).toMatchObject({ status: 'skipped', skipReason: 'paused', messages: [] });
    expect(t.agent.runTurn).toHaveBeenCalled();
    expect(t.saved).toEqual([]);
    expect(t.telegram.notifyHandoff).not.toHaveBeenCalled();
    // The model call was made: its trace is kept, marked with why nothing came of it.
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(expect.objectContaining({ error: 'paused', messages: [] }));
    // The owner's test chat and the simulator never ask: a paused store can still be tried.
    expect((await setup({ stoppedMidTurn: true }).run('demo')).status).toBe('replied');
    expect((await setup({ stoppedMidTurn: true }).run('live', { ignorePause: true })).status).toBe('replied');
  });

  it("sends nothing live without the owner's reply permission, and drafts nothing in learning mode without the read one", async () => {
    const noReply = setup({ settings: { directReply: false } });
    expect(await noReply.run('live')).toMatchObject({ status: 'skipped', skipReason: 'no_permission', messages: [] });
    expect(noReply.agent.runTurn).not.toHaveBeenCalled();
    expect((await setup({ settings: { directRead: false } }).run('dry_run')).skipReason).toBe('no_permission');
    // Each gate needs only its own permission.
    expect((await setup({ settings: { directRead: false } }).run('live')).status).toBe('replied');
    expect((await setup({ settings: { directReply: false } }).run('dry_run')).status).toBe('replied');
    // The owner's test chat and the simulator run in demo mode: neither permission is needed.
    expect((await setup({ settings: { directRead: false, directReply: false } }).run('demo')).status).toBe('replied');
  });

  it('goes quiet when the plan is unpaid: no reply, no handoff line, nothing the customer sees', async () => {
    const t = setup({ subscriptionActive: false });
    const result = await t.run('live');
    expect(result).toMatchObject({ status: 'skipped', skipReason: 'subscription_inactive', messages: [], handoff: null });
    expect(t.agent.runTurn).not.toHaveBeenCalled();
    expect(t.saved).toEqual([]);
  });

  it("doesn't take on a new conversation once the trial's conversations are used up", async () => {
    const t = setup({ trialHasRoom: false });
    expect((await t.run('live')).skipReason).toBe('subscription_inactive');
    expect(t.agent.runTurn).not.toHaveBeenCalled();
  });

  it('counts a conversation the bot took on live, and not demo or test ones', async () => {
    const live = setup();
    await live.run('live');
    await new Promise((r) => setImmediate(r));
    expect(live.subscriptions.recordConversation).toHaveBeenCalledWith('t1');

    const demo = setup();
    await demo.run('demo');
    expect(demo.subscriptions.recordConversation).not.toHaveBeenCalled();
  });

  it('saves the products the reply was about with the reply, for later turns', async () => {
    const t = setup({
      agent: agentResult({
        steps: [
          {
            attempt: 1,
            text: '',
            finishReason: 'tool-calls',
            toolCalls: [{ toolName: 'get_product', input: { productRef: '5d041fb6' } }],
            toolResults: [{ toolName: 'get_product', output: { ref: '5d041fb6', title: 'Сорочка льон' } }],
          },
        ],
      }),
    });
    await t.run();
    const reply = t.saved.find((m) => (m.payload as { kind: string }).kind === 'reply');
    expect(reply?.payload).toMatchObject({ products: [{ ref: '5d041fb6', title: 'Сорочка льон' }] });
    expect(t.saved.find((m) => (m.payload as { kind: string }).kind === 'welcome')?.payload).not.toHaveProperty('products');
  });

  it("opens the conversation's first reply with the welcome line, and tells the agent not to greet", async () => {
    const t = setup();
    const result = await t.run();
    expect(result.messages.map((m) => m.kind)).toEqual(['welcome', 'reply']);
    expect((t.agent.runTurn.mock.calls[0][0].notes ?? []).join(' ')).toContain('do not greet');
    expect((await setup({ botReplied: true }).run()).messages.map((m) => m.kind)).toEqual(['reply']);
  });

  it("sends no welcome line and no first-reply note for an agency that doesn't announce the agent as an AI (3d)", async () => {
    const quiet = setup({ settings: { profile: 'agency', agencyConfig: { style: { announceAi: false } } } });
    const result = await quiet.run('demo');
    expect(result.messages.map((m) => m.kind)).toEqual(['reply']);
    expect((quiet.agent.runTurn.mock.calls[0][0].notes ?? []).join(' ')).not.toContain('welcome line');

    // An agency that announces (the default) keeps both, with its own note.
    const announcing = setup({ settings: { profile: 'agency', agencyConfig: { style: {} } } });
    expect((await announcing.run('demo')).messages.map((m) => m.kind)).toEqual(['welcome', 'reply']);
    expect((announcing.agent.runTurn.mock.calls[0][0].notes ?? []).join(' ')).toContain("The agency's welcome line is sent");

    // A shop always announces, whatever its flow config holds.
    const shop = setup({ settings: { agencyConfig: { style: { announceAi: false } } } });
    expect((await shop.run('demo')).messages.map((m) => m.kind)).toEqual(['welcome', 'reply']);
  });

  it('ends a handoff with the store announce line, and escalates only in live mode', async () => {
    const handoff = agentResult({ reply: null, handoff: { reason: 'complaint_or_return', summaryForManager: 'Повернення' } });
    const demo = setup({ botReplied: true, agent: handoff });
    const result = await demo.run('demo');
    expect(result.messages).toEqual([{ kind: 'handoff_announce', text: 'Передаю менеджеру.' }]);
    expect(demo.conversations.escalate).not.toHaveBeenCalled();

    const live = setup({ botReplied: true, agent: handoff, settings: { handoffAnnounce: undefined } });
    expect((await live.run('live')).messages[0].text).toBe(DEFAULT_HANDOFF_ANNOUNCE);
    expect(live.conversations.escalate).toHaveBeenCalledWith('c1', 'complaint_or_return');
    expect(live.telegram.notifyHandoff.mock.calls[0][0]).toMatchObject({ summary: 'Повернення' });
  });

  it('places a staged order and sends payment details once claimed', async () => {
    const t = setup({
      botReplied: true,
      agent: agentResult({
        effects: [
          { type: 'place_order', checkoutSessionId: 's1' },
          { type: 'send_payment_details', checkoutSessionId: 's1', text: 'IBAN UA00' },
        ],
      }),
    });
    const result = await t.run();
    expect(result.committed).toEqual({ orderId: 'o1', paymentDetailsSent: true });
    expect(result.messages.map((m) => m.kind)).toEqual(['reply', 'payment_details']);
    expect(t.drafts.placeOrder).toHaveBeenCalledWith('t1', 's1', 'simulator');
  });

  it('does not repeat payment details that were already claimed', async () => {
    const t = setup({
      botReplied: true,
      paymentClaim: false,
      agent: agentResult({ effects: [{ type: 'send_payment_details', checkoutSessionId: 's1', text: 'IBAN UA00' }] }),
    });
    expect((await t.run()).messages.map((m) => m.kind)).toEqual(['reply']);
  });

  it('drops the reply and hands off when the order cannot be placed', async () => {
    const t = setup({
      botReplied: true,
      placeOrder: { ok: false, error: 'No longer in stock: Сорочка льон.' },
      agent: agentResult({ reply: 'Замовлення оформлено!', effects: [{ type: 'place_order', checkoutSessionId: 's1' }] }),
    });
    const result = await t.run();
    expect(result.handoff?.reason).toBe('order_failed');
    expect(result.messages.map((m) => m.kind)).toEqual(['handoff_announce']);
  });

  it('commits and saves nothing in dry run, but returns what would have been sent', async () => {
    const t = setup({
      agent: agentResult({
        effects: [
          { type: 'place_order', checkoutSessionId: 's1' },
          { type: 'send_payment_details', checkoutSessionId: 's1', text: 'IBAN UA00' },
        ],
      }),
    });
    const result = await t.run('dry_run');
    expect(result.messages.map((m) => m.kind)).toEqual(['welcome', 'reply', 'payment_details']);
    expect(t.drafts.placeOrder).not.toHaveBeenCalled();
    expect(t.drafts.claimPaymentDetailsSend).not.toHaveBeenCalled();
    expect(t.saved).toEqual([]);
  });

  it('turns an agent crash into an announced handoff and always releases the lease', async () => {
    const t = setup({ botReplied: true, agent: new Error('boom') });
    const result = await t.run();
    expect(result.handoff?.reason).toBe('runner_error');
    expect(result.messages.map((m) => m.kind)).toEqual(['handoff_announce']);
    expect(t.queries.at(-1)).toContain('SET processing_until = NULL');
  });

  it('hands a customer sending more than 60 messages an hour to a manager without running the agent (live only)', async () => {
    const live = setup({ botReplied: true, messagesLastHour: 61 });
    const result = await live.run('live');
    expect(result.handoff?.reason).toBe('rate_limited');
    expect(live.agent.runTurn).not.toHaveBeenCalled();
    expect(live.conversations.escalate).toHaveBeenCalledWith('c1', 'rate_limited');

    const demo = setup({ botReplied: true, messagesLastHour: 61 });
    expect((await demo.run('demo')).handoff).toBeNull();
    expect(demo.agent.runTurn).toHaveBeenCalled();
  });
});

describe('TurnRunner: the agency profile', () => {
  const AGENCY = { profile: 'agency' };

  it("answers an agency store's live turn (stage 3a), and still never sends live for a profile this build doesn't know", async () => {
    const agency = setup({ settings: AGENCY });
    const result = await agency.run('live');
    expect(result).toMatchObject({ status: 'replied', engagement: { rule: 'screen', verdict: 'client' } });
    // The source too: the read on first contact runs only for a real Instagram turn (stage 5a).
    expect(agency.engagement.decide).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 't1', conversationId: 'c1', customerId: 'u1', mode: 'live', source: expect.any(String) }),
    );
    expect(agency.agent.runTurn).toHaveBeenCalled();

    const unknown = setup({ settings: { profile: 'florist' } });
    expect(await unknown.run('live')).toMatchObject({ status: 'skipped', skipReason: 'profile_unavailable' });
    expect(unknown.agent.runTurn).not.toHaveBeenCalled();
    expect(unknown.engagement.decide).not.toHaveBeenCalled();
  });

  it('runs the agency in demo and dry runs, without product matching and with its own first-reply note', async () => {
    for (const mode of ['demo', 'dry_run'] as const) {
      const t = setup({ settings: AGENCY });
      expect((await t.run(mode)).status).toBe('replied');
      expect(t.media.resolve).not.toHaveBeenCalled();
      expect((t.agent.runTurn.mock.calls[0][0].notes ?? []).join(' ')).toContain("The agency's welcome line is sent");
    }
    const shop = setup();
    await shop.run('demo');
    expect(shop.media.resolve).toHaveBeenCalled();
    expect((shop.agent.runTurn.mock.calls[0][0].notes ?? []).join(' ')).toContain("the shop's AI assistant");
  });

  it('sends nothing on a silent turn: no welcome line, no effects, and a trace with the reason', async () => {
    const t = setup({
      settings: AGENCY,
      agent: agentResult({
        reply: null,
        effects: [],
        attempts: [{ text: '', grounding: [], style: [] }],
        silence: { reason: 'team' },
      }),
    });
    const result = await t.run('demo');
    expect(result).toMatchObject({ status: 'silent', silentReason: 'team', messages: [], handoff: null });
    expect(t.saved).toEqual([]);
    expect(t.conversations.escalate).not.toHaveBeenCalled();
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'silent', silentReason: 'team', messages: [] }),
    );
  });

  it('keeps the trace of a shop turn as it was: no silent reason, the usual decision', async () => {
    const t = setup({ botReplied: true });
    await t.run('demo');
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(expect.objectContaining({ decision: 'reply', silentReason: null }));
  });

  it('submits a lead in demo and returns the team card instead of sending it', async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      agent: agentResult({ reply: 'Передала заявку команді.', effects: [{ type: 'submit_lead', briefId: 'b1' }] }),
    });
    const result = await t.run('demo');
    expect(t.leads.submit).toHaveBeenCalledWith('t1', 'b1');
    expect(result.committed).toEqual({ orderId: null, paymentDetailsSent: false, leadBriefId: 'b1', leadCard: 'CARD' });
    expect(t.telegram.notifyLead).not.toHaveBeenCalled();
    expect(t.leads.claimNotify).not.toHaveBeenCalled();
    expect(result.messages.map((m) => m.kind)).toEqual(['reply']);
  });

  it('commits nothing in a dry run, and sends no card for a brief that was already submitted', async () => {
    const effects = [{ type: 'submit_lead' as const, briefId: 'b1' }];
    const dry = setup({ settings: AGENCY, botReplied: true, agent: agentResult({ effects }) });
    expect((await dry.run('dry_run')).committed).toEqual({ orderId: null, paymentDetailsSent: false });
    expect(dry.leads.submit).not.toHaveBeenCalled();

    const again = setup({ settings: AGENCY, botReplied: true, leads: { submit: false }, agent: agentResult({ effects }) });
    const result = await again.run('demo');
    expect(result.committed).toEqual({ orderId: null, paymentDetailsSent: false, leadBriefId: 'b1' });
    expect(again.telegram.leadCardMessage).not.toHaveBeenCalled();
  });

  it('drops the reply and hands off when the brief cannot be submitted', async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      leads: { submit: new Error('db down') },
      agent: agentResult({ reply: 'Передала заявку команді.', effects: [{ type: 'submit_lead', briefId: 'b1' }] }),
    });
    const result = await t.run('demo');
    expect(result.handoff?.reason).toBe('lead_failed');
    expect(result.messages.map((m) => m.kind)).toEqual(['handoff_announce']);
  });

  it('sends a «що входить» text word for word after the reply, and records it outside dry runs', async () => {
    const effects = [{ type: 'send_text' as const, purpose: 'service_details' as const, key: 'tiktok', text: 'У ведення входить…' }];
    const demo = setup({ settings: AGENCY, botReplied: true, agent: agentResult({ reply: 'Ось що входить:', effects }) });
    const result = await demo.run('demo');
    expect(result.messages).toEqual([
      expect.objectContaining({ kind: 'reply', text: 'Ось що входить:' }),
      expect.objectContaining({ kind: 'service_details', text: 'У ведення входить…' }),
    ]);
    expect(demo.leads.recordDetailsSent).toHaveBeenCalledWith({ tenantId: 't1', conversationId: 'c1', customerId: 'u1' }, 'tiktok');

    const dry = setup({ settings: AGENCY, botReplied: true, agent: agentResult({ reply: 'Ось що входить:', effects }) });
    expect((await dry.run('dry_run')).messages.map((m) => m.kind)).toEqual(['reply', 'service_details']);
    expect(dry.leads.recordDetailsSent).not.toHaveBeenCalled();
  });

  it('returns one addition per brief in demo, merging the turn\'s changes, and none in a dry run', async () => {
    const effects: StagedEffect[] = [
      { type: 'lead_update', briefId: 'b1', changes: { answers: { goal: 'продажі' } } },
      { type: 'lead_update', briefId: 'b1', changes: { answers: { budget: 'до 25 тисяч' } } },
    ];
    const demo = setup({ settings: AGENCY, botReplied: true, agent: agentResult({ reply: 'Записала.', effects }) });
    const result = await demo.run('demo');
    // The line under the card, and the card as it now reads.
    expect(result.committed.leadUpdate).toBe('ADDED\n\nCARD');
    expect(demo.telegram.leadCardMessage).toHaveBeenCalledWith(expect.anything(), { updatedAt: expect.stringMatching(/^\d\d:\d\d$/) });
    expect(demo.telegram.leadAddedLine).toHaveBeenCalledTimes(1);
    expect(demo.telegram.leadAddedLine).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'c1', answers: [expect.objectContaining({ value: 'продажі' }), expect.objectContaining({ value: 'до 25 тисяч' })] }),
    );
    expect(demo.telegram.notifyLeadUpdate).not.toHaveBeenCalled();

    const dry = setup({ settings: AGENCY, botReplied: true, agent: agentResult({ reply: 'Записала.', effects }) });
    expect((await dry.run('dry_run')).committed.leadUpdate).toBeUndefined();
    expect(dry.telegram.leadAddedLine).not.toHaveBeenCalled();
  });

  describe('live', () => {
    it('sends the team card once, when the brief was claimed, with «Не лід — не відповідати» under it', async () => {
      const t = setup({
        settings: AGENCY,
        botReplied: true,
        agent: agentResult({ reply: 'Передала заявку команді.', effects: [{ type: 'submit_lead', briefId: 'b1' }] }),
      });
      const result = await t.run('live');
      expect(t.leads.claimNotify).toHaveBeenCalledWith('t1', 'b1');
      expect(t.telegram.notifyLead).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: 't1', conversationId: 'c1', kind: 'client', customerName: 'Іван' }),
        [{ text: 'Не лід — не відповідати', data: 'eg:m:u1' }],
      );
      expect(result.committed.leadCard).toBeUndefined();
      // Where the card went is kept, so what the lead adds later is edited into it.
      await new Promise((r) => setImmediate(r));
      expect(t.leads.saveCardMessages).toHaveBeenCalledWith('t1', 'b1', [{ chatId: '111', messageId: 501 }]);
    });

    it('tells the team once when a contact whose brief went to them writes again', async () => {
      const t = setup({ settings: AGENCY, botReplied: true, leads: { followUp: BRIEF } });
      await t.run('live');
      await new Promise((r) => setImmediate(r));
      expect(t.leads.claimFollowUp).toHaveBeenCalledWith({ tenantId: 't1', conversationId: 'c1', customerId: 'u1' }, expect.any(Date));
      expect(t.telegram.notifyLeadWroteAgain).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: 't1', conversationId: 'c1', services: ['tiktok'] }),
        [],
      );
    });

    it('sends the team the addition on its own when the card has no kept messages, instead of returning it', async () => {
      const effects = [{ type: 'lead_update' as const, briefId: 'b1', changes: { answers: { goal: 'продажі' } } }];
      const t = setup({ settings: AGENCY, botReplied: true, agent: agentResult({ reply: 'Записала.', effects }) });
      const result = await t.run('live');
      await new Promise((r) => setImmediate(r));
      expect(t.telegram.updateLeadCard).not.toHaveBeenCalled();
      expect(t.telegram.notifyLeadUpdate).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 't1', conversationId: 'c1' }));
      expect(result.committed.leadUpdate).toBeUndefined();
    });

    it("edits the addition into the lead's card, with «Не лід» kept, and replies under it", async () => {
      const card = [{ chatId: '111', messageId: 501 }];
      const effects = [{ type: 'lead_update' as const, briefId: 'b1', changes: { answers: { goal: 'продажі' } } }];
      const t = setup({ settings: AGENCY, botReplied: true, leads: { card }, agent: agentResult({ reply: 'Записала.', effects }) });
      await t.run('live');
      await new Promise((r) => setImmediate(r));
      expect(t.leads.cardMessages).toHaveBeenCalledWith('t1', 'b1');
      expect(t.telegram.leadCardMessage).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'c1' }), {
        updatedAt: expect.stringMatching(/^\d\d:\d\d$/),
      });
      expect(t.telegram.updateLeadCard).toHaveBeenCalledWith(
        card,
        'CARD',
        [{ text: 'Не лід — не відповідати', data: 'eg:m:u1' }],
        expect.objectContaining({ answers: [expect.objectContaining({ value: 'продажі' })] }),
      );
      expect(t.telegram.notifyLeadUpdate).not.toHaveBeenCalled();

      // The card is gone or its chat disconnected: the addition goes on its own.
      const lost = setup({ settings: AGENCY, botReplied: true, leads: { card }, cardUpdated: false, agent: agentResult({ reply: 'Записала.', effects }) });
      await lost.run('live');
      await new Promise((r) => setImmediate(r));
      expect(lost.telegram.notifyLeadUpdate).toHaveBeenCalledTimes(1);
    });

    it("answers the lead's card with «Лід написав знову» when its messages were kept", async () => {
      const card = [{ chatId: '111', messageId: 501 }];
      const t = setup({ settings: AGENCY, botReplied: true, leads: { followUp: BRIEF, card } });
      await t.run('live');
      await new Promise((r) => setImmediate(r));
      expect(t.telegram.notifyLeadWroteAgain).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 't1' }), card);
    });

    it('asks nothing about follow-ups for a shop', async () => {
      const t = setup({ botReplied: true });
      await t.run('live');
      expect(t.leads.claimFollowUp).not.toHaveBeenCalled();
    });
  });
});

describe('TurnRunner: engagement (stage 3a)', () => {
  const AGENCY = { profile: 'agency' };
  const crash = agentResult({ reply: null, handoff: { reason: 'agent_error', summaryForManager: null } });

  it("never calls EngagementService for a shop, in any mode, nor on a failure", async () => {
    for (const mode of ['live', 'demo', 'dry_run'] as const) {
      const t = setup();
      expect((await t.run(mode)).status).toBe('replied');
      const failed = setup({ agent: crash });
      expect((await failed.run(mode)).status).toBe('handed_off');
      for (const s of [t, failed]) {
        expect(s.engagement.decide).not.toHaveBeenCalled();
        expect(s.engagement.repliedIn).not.toHaveBeenCalled();
        expect(s.engagement.noticeFailure).not.toHaveBeenCalled();
      }
    }
    const result = await setup().run('live');
    expect(result).not.toHaveProperty('engagement');
  });

  it('ends a turn the rules silence before the model: no agent call, no welcome line, a trace with the reason and the rule', async () => {
    const t = setup({ settings: AGENCY, engagement: { answer: false, rule: 'no_words', silentReason: 'no_words' } });
    const result = await t.run('demo');
    expect(result).toEqual(
      expect.objectContaining({ status: 'silent', silentReason: 'no_words', messages: [], handoff: null, agent: null, engagement: { rule: 'no_words' } }),
    );
    expect(t.agent.runTurn).not.toHaveBeenCalled();
    expect(t.media.resolve).not.toHaveBeenCalled();
    expect(t.saved).toEqual([]);
    expect(t.conversations.escalate).not.toHaveBeenCalled();
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'silent',
        silentReason: 'no_words',
        handoffReason: null,
        agentResult: null,
        messages: [],
        engagement: expect.objectContaining({ rule: 'no_words' }),
      }),
    );
  });

  it('asks the team about a turn the screen silenced only when it is live, without waiting for it', async () => {
    const decision: EngagementDecision = {
      answer: false,
      rule: 'screen',
      verdict: 'unclear',
      silentReason: 'unclear',
      screen: { model: 'mini', ms: 300 },
    };
    const live = setup({ settings: AGENCY, engagement: decision });
    expect(await live.run('live')).toMatchObject({ status: 'silent', silentReason: 'unclear', engagement: { rule: 'screen', verdict: 'unclear' } });
    expect(live.engagement.maybeAskTeam).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'u1', mode: 'live' }), decision);
    expect(live.traces.persistAgentTurn).toHaveBeenCalledWith(expect.objectContaining({ engagement: decision }));

    for (const mode of ['demo', 'dry_run'] as const) {
      const t = setup({ settings: AGENCY, engagement: decision });
      expect((await t.run(mode)).status).toBe('silent');
      expect(t.engagement.maybeAskTeam).not.toHaveBeenCalled();
    }
  });

  it('records the rule of a turn it lets through, on the trace and the result', async () => {
    const t = setup({ settings: AGENCY, engagement: { answer: true, rule: 'campaign' } });
    const result = await t.run('demo');
    expect(result).toMatchObject({ status: 'replied', engagement: { rule: 'campaign' } });
    expect(t.agent.runTurn).toHaveBeenCalled();
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'reply', engagement: expect.objectContaining({ rule: 'campaign' }) }),
    );
  });

  it("passes the rules' note to the agent: the team said to answer this contact (3b)", async () => {
    const engaged = setup({ settings: AGENCY, engagement: { answer: true, rule: 'engaged', note: 'The team asked you to answer.' } });
    await engaged.run('demo');
    expect(engaged.agent.runTurn.mock.calls[0][0].notes).toContain('The team asked you to answer.');

    const screened = setup({ settings: AGENCY });
    await screened.run('demo');
    expect(screened.agent.runTurn.mock.calls[0][0].notes ?? []).not.toContain('The team asked you to answer.');
  });

  it('keeps a failure before the first reply silent, live and in learning, with one notice and the error on the trace', async () => {
    for (const mode of ['live', 'dry_run'] as const) {
      const t = setup({ settings: AGENCY, agent: crash });
      const result = await t.run(mode);
      expect(result).toMatchObject({ status: 'silent', silentReason: 'failed_before_reply', messages: [], handoff: null });
      expect(t.saved).toEqual([]);
      expect(t.conversations.escalate).not.toHaveBeenCalled();
      expect(t.telegram.notifyHandoff).not.toHaveBeenCalled();
      expect(t.engagement.repliedIn).toHaveBeenCalledWith('t1', 'c1');
      expect(t.engagement.noticeFailure).toHaveBeenCalledTimes(1);
      expect(t.engagement.noticeFailure).toHaveBeenCalledWith({ tenantId: 't1', conversationId: 'c1', reason: 'agent_error' });
      expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
        expect.objectContaining({ decision: 'silent', silentReason: 'failed_before_reply', handoffReason: 'agent_error', messages: [] }),
      );
    }

    // A crash in the runner keeps its error.
    const thrown = setup({ settings: AGENCY, agent: new Error('boom') });
    expect(await thrown.run('live')).toMatchObject({ status: 'silent', silentReason: 'failed_before_reply' });
    expect(thrown.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'silent', handoffReason: 'runner_error', error: 'boom' }),
    );
  });

  it('hands off as before in demo mode, and once the agent has replied in the conversation', async () => {
    const demo = setup({ settings: AGENCY, agent: crash });
    expect(await demo.run('demo')).toMatchObject({ status: 'handed_off', handoff: { reason: 'agent_error' } });
    expect(demo.engagement.noticeFailure).not.toHaveBeenCalled();

    const replied = setup({ settings: AGENCY, agent: crash, botReplied: true });
    const result = await replied.run('live');
    expect(result).toMatchObject({ status: 'handed_off', handoff: { reason: 'agent_error' } });
    expect(result.messages.map((m) => m.kind)).toEqual(['handoff_announce']);
    expect(replied.conversations.escalate).toHaveBeenCalledWith('c1', 'agent_error');
    expect(replied.engagement.noticeFailure).not.toHaveBeenCalled();
  });

  it('treats the rate limit the same way, without a notice to us: silent before the first reply, a handoff after it', async () => {
    const before = setup({ settings: AGENCY, messagesLastHour: 61 });
    expect(await before.run('live')).toMatchObject({ status: 'silent', silentReason: 'failed_before_reply' });
    expect(before.agent.runTurn).not.toHaveBeenCalled();
    expect(before.conversations.escalate).not.toHaveBeenCalled();
    expect(before.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'silent', handoffReason: 'rate_limited' }),
    );
    // A contact who writes that much isn't a failure of ours.
    expect(before.engagement.noticeFailure).not.toHaveBeenCalled();

    const after = setup({ settings: AGENCY, messagesLastHour: 61, botReplied: true });
    expect((await after.run('live')).handoff?.reason).toBe('rate_limited');
    expect(after.conversations.escalate).toHaveBeenCalledWith('c1', 'rate_limited');
  });

  it('keeps a lead that could not be submitted silent before the first reply, and commits nothing', async () => {
    const effects: StagedEffect[] = [
      { type: 'submit_lead', briefId: 'b1' },
      { type: 'send_text', purpose: 'service_details', key: 'tiktok', text: 'У ведення входить…' },
    ];
    const t = setup({ settings: AGENCY, leads: { submit: new Error('db down') }, agent: agentResult({ reply: 'Передала.', effects }) });
    const result = await t.run('live');
    expect(result).toMatchObject({ status: 'silent', silentReason: 'failed_before_reply', committed: { orderId: null, paymentDetailsSent: false } });
    expect(t.leads.recordDetailsSent).not.toHaveBeenCalled();
    expect(t.telegram.notifyLead).not.toHaveBeenCalled();
    expect(t.engagement.noticeFailure).toHaveBeenCalledWith(expect.objectContaining({ reason: 'lead_failed' }));
  });
});

describe('TurnRunner: asking the team (stage 3c)', () => {
  const AGENCY = { profile: 'agency' };
  const ASK: StagedEffect = { type: 'ask_team', about: 'agency', question: 'Чи ведемо LinkedIn і яка ціна?' };
  const asking = agentResult({ reply: 'Уточню в команди й повернуся з відповіддю.', effects: [ASK] });
  /** The agent's «уточню» is the last message: only an answer waiting to be passed on makes it a turn. */
  const AFTER_ASKING = [
    { role: 'customer', text: 'Скільки коштує ведення LinkedIn?' },
    { role: 'bot', text: 'Уточню в команди й повернуся з відповіддю.' },
  ];

  it('never touches team questions for a shop: no lookup, no permission to ask, nothing committed', async () => {
    for (const mode of ['live', 'demo', 'dry_run'] as const) {
      const t = setup({ agent: agentResult({ effects: [ASK] }) });
      await t.run(mode);
      expect(t.teamQuestions.unrelayed).not.toHaveBeenCalled();
      expect(t.teamQuestions.ask).not.toHaveBeenCalled();
      expect(t.teamQuestions.markRelayed).not.toHaveBeenCalled();
      expect(t.telegram.chatIdsFor).not.toHaveBeenCalled();
      expect(t.agent.runTurn.mock.calls[0][0]).not.toHaveProperty('canAskTeam');
    }
    // And a shop turn after its own last message is still nothing to answer.
    expect((await setup({ history: AFTER_ASKING }).run('demo')).skipReason).toBe('nothing_to_answer');
  });

  it('lets the agency agent ask in demo and dry runs, and live only with a Telegram chat to send it to', async () => {
    const demo = setup({ settings: AGENCY, chats: [] });
    await demo.run('demo');
    expect(demo.agent.runTurn.mock.calls[0][0].canAskTeam).toBe(true);
    const dry = setup({ settings: AGENCY, chats: [] });
    await dry.run('dry_run');
    expect(dry.agent.runTurn.mock.calls[0][0].canAskTeam).toBe(true);
    const liveWithChat = setup({ settings: AGENCY, chats: ['111'] });
    await liveWithChat.run('live');
    expect(liveWithChat.agent.runTurn.mock.calls[0][0].canAskTeam).toBe(true);
    const liveWithout = setup({ settings: AGENCY, chats: [] });
    await liveWithout.run('live');
    expect(liveWithout.agent.runTurn.mock.calls[0][0].canAskTeam).toBe(false);
  });

  it('records the question in demo and returns it; sends it live; records nothing in a dry run but traces it', async () => {
    const demo = setup({ settings: AGENCY, botReplied: true, agent: asking, history: [{ role: 'customer', text: 'Скільки коштує LinkedIn?' }] });
    const result = await demo.run('demo');
    expect(demo.teamQuestions.ask).toHaveBeenCalledWith({
      tenantId: 't1',
      conversationId: 'c1',
      customerId: 'u1',
      about: 'agency',
      question: 'Чи ведемо LinkedIn і яка ціна?',
      contactWords: 'Скільки коштує LinkedIn?',
      mode: 'demo',
    });
    expect(result.committed.teamQuestion).toEqual({ number: 9, question: 'Чи ведемо LinkedIn?', text: '❓ Питання №9' });
    expect(result.messages.map((m) => m.kind)).toEqual(['reply']);
    expect(demo.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ teamQuestions: { asked: { number: 9, about: 'agency', question: 'Чи ведемо LinkedIn?' } } }),
    );

    const live = setup({ settings: AGENCY, botReplied: true, agent: asking });
    await live.run('live');
    expect(live.teamQuestions.ask).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live' }));

    const dry = setup({ settings: AGENCY, botReplied: true, agent: asking });
    const dryResult = await dry.run('dry_run');
    expect(dry.teamQuestions.ask).not.toHaveBeenCalled();
    expect(dryResult.committed.teamQuestion).toBeUndefined();
    expect(dry.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ teamQuestions: { asked: { number: null, about: 'agency', question: 'Чи ведемо LinkedIn і яка ціна?' } } }),
    );
  });

  it("drops the «уточню» reply and hands off when the question can't be recorded, silently before the first reply", async () => {
    for (const ask of [null, new Error('db down')]) {
      const after = setup({ settings: AGENCY, botReplied: true, agent: asking, team: { ask } });
      const result = await after.run('demo');
      expect(result.handoff?.reason).toBe('team_question_failed');
      expect(result.messages.map((m) => m.kind)).toEqual(['handoff_announce']);
    }
    const before = setup({ settings: AGENCY, agent: asking, team: { ask: null } });
    expect(await before.run('live')).toMatchObject({ status: 'silent', silentReason: 'failed_before_reply' });
    expect(before.engagement.noticeFailure).toHaveBeenCalledWith(expect.objectContaining({ reason: 'team_question_failed' }));
  });

  it('commits no question beside a handoff: a person takes the conversation', async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      agent: agentResult({ reply: 'Передаю менеджеру.', effects: [ASK], handoff: { reason: 'customer_asked_for_human', summaryForManager: null } }),
    });
    await t.run('demo');
    expect(t.teamQuestions.ask).not.toHaveBeenCalled();
  });

  describe('the silent check (stage 3f)', () => {
    const WAITING = agentResult({
      reply: null,
      effects: [ASK],
      waiting: { reason: 'waiting_for_team' },
      attempts: [{ text: 'Уточню в команди.', grounding: [], style: [] }],
    });
    const ASKED = [{ role: 'customer', text: 'Скільки коштує LinkedIn?' }];

    it('commits the question and sends nothing, not even the welcome line, in every mode', async () => {
      for (const mode of ['live', 'demo', 'dry_run'] as const) {
        // A first reply: the welcome line would go with any message.
        const t = setup({ settings: AGENCY, agent: WAITING, history: ASKED });
        const result = await t.run(mode);
        expect(result).toMatchObject({ status: 'silent', silentReason: 'waiting_for_team', messages: [], handoff: null });
        expect(t.saved).toEqual([]);
        expect(t.conversations.escalate).not.toHaveBeenCalled();
        if (mode === 'dry_run') {
          expect(t.teamQuestions.ask).not.toHaveBeenCalled();
        } else {
          expect(t.teamQuestions.ask).toHaveBeenCalledWith(expect.objectContaining({ mode, about: 'agency', contactWords: 'Скільки коштує LinkedIn?' }));
          expect(result.committed.teamQuestion).toEqual({ number: 9, question: 'Чи ведемо LinkedIn?', text: '❓ Питання №9' });
        }
        expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
          expect.objectContaining({
            decision: 'silent',
            silentReason: 'waiting_for_team',
            teamQuestions: { asked: expect.objectContaining({ about: 'agency' }) },
          }),
        );
        // Nothing went out, so the plan's conversation count waits for the reply.
        expect(t.subscriptions.recordConversation).not.toHaveBeenCalled();
      }
    });

    it('still commits a brief and a message to the team from the same turn', async () => {
      const t = setup({
        settings: AGENCY,
        history: ASKED,
        agent: agentResult({
          reply: null,
          waiting: { reason: 'waiting_for_team' },
          effects: [ASK, { type: 'submit_lead', briefId: 'b1' }, { type: 'tell_team', note: 'Клієнт надіслав фото.' }],
        }),
      });
      const result = await t.run('demo');
      expect(result.status).toBe('silent');
      expect(t.leads.submit).toHaveBeenCalledWith('t1', 'b1');
      expect(t.teamQuestions.tell).toHaveBeenCalled();
      expect(result.committed).toMatchObject({ leadBriefId: 'b1', leadCard: 'CARD', teamNotice: { note: 'Клієнт погодив монтаж.' } });
      expect(result.messages).toEqual([]);
    });

    it("a question that can't be recorded is the failure it was: silent before the first reply, a handoff after", async () => {
      const before = setup({ settings: AGENCY, agent: WAITING, history: ASKED, team: { ask: null } });
      expect(await before.run('live')).toMatchObject({ status: 'silent', silentReason: 'failed_before_reply' });
      expect(before.engagement.noticeFailure).toHaveBeenCalledWith(expect.objectContaining({ reason: 'team_question_failed' }));
      const after = setup({ settings: AGENCY, botReplied: true, agent: WAITING, history: ASKED, team: { ask: null } });
      const result = await after.run('demo');
      expect(result.handoff?.reason).toBe('team_question_failed');
      expect(result.messages.map((m) => m.kind)).toEqual(['handoff_announce']);
    });

    it("the turn with the team's answer is the first reply: the welcome line, then the reply, and the answer relayed", async () => {
      const t = setup({
        settings: AGENCY,
        history: ASKED,
        team: { unrelayed: [{ id: 'q9', number: 9 }] },
        agent: agentResult({ reply: 'Так, ведемо LinkedIn — від 14 000 грн. Чим займається ваш бізнес?' }),
      });
      const result = await t.run('demo');
      expect(result.status).toBe('replied');
      expect(result.messages.map((m) => m.kind)).toEqual(['welcome', 'reply']);
      expect(t.teamQuestions.markRelayed).toHaveBeenCalledWith('t1', ['q9']);
    });
  });

  it("runs the turn that passes the team's answer on, though the agent's message is the last one, and marks it relayed", async () => {
    const waiting = { unrelayed: [{ id: 'q3', number: 3 }] };
    const t = setup({ settings: AGENCY, botReplied: true, history: AFTER_ASKING, team: waiting, agent: agentResult({ reply: 'LinkedIn ведемо: від 14 000 грн.' }) });
    const result = await t.run('demo');
    expect(result.status).toBe('replied');
    expect(t.teamQuestions.unrelayed).toHaveBeenCalledWith('t1', 'c1');
    expect(t.teamQuestions.markRelayed).toHaveBeenCalledWith('t1', ['q3']);
    expect(result.committed.teamAnswersRelayed).toEqual([3]);
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(expect.objectContaining({ teamQuestions: { relayed: [3] } }));

    // Nothing waiting: the agent's own last message is nothing to answer.
    expect((await setup({ settings: AGENCY, botReplied: true, history: AFTER_ASKING }).run('demo')).skipReason).toBe('nothing_to_answer');
  });

  it('marks nothing relayed in a dry run, without a reply, or when the agent stays silent', async () => {
    const waiting = { unrelayed: [{ id: 'q3', number: 3 }] };
    const dry = setup({ settings: AGENCY, botReplied: true, history: AFTER_ASKING, team: waiting });
    await dry.run('dry_run');
    const handedOff = setup({
      settings: AGENCY,
      botReplied: true,
      history: AFTER_ASKING,
      team: waiting,
      agent: agentResult({ reply: null, handoff: { reason: 'needs_person', summaryForManager: null } }),
    });
    await handedOff.run('demo');
    const silent = setup({
      settings: AGENCY,
      botReplied: true,
      history: AFTER_ASKING,
      team: waiting,
      agent: agentResult({ reply: null, attempts: [{ text: '', grounding: [], style: [] }], silence: { reason: 'no_words' } }),
    });
    await silent.run('demo');
    for (const t of [dry, handedOff, silent]) expect(t.teamQuestions.markRelayed).not.toHaveBeenCalled();
  });
});

describe('TurnRunner: telling the team about a current client (stage 3e)', () => {
  const AGENCY = { profile: 'agency' };
  const TELL: StagedEffect = { type: 'tell_team', note: 'Клієнт погодив чорновий монтаж: можна публікувати.' };
  const telling = agentResult({ reply: 'Дякуємо! Передали команді 🙌', effects: [TELL] });

  it('records the message in demo and returns it; sends it live; records nothing in a dry run but traces it', async () => {
    const demo = setup({ settings: AGENCY, botReplied: true, agent: telling, history: [{ role: 'customer', text: 'Все супер, публікуйте 👍' }] });
    const result = await demo.run('demo');
    expect(demo.teamQuestions.tell).toHaveBeenCalledWith({
      tenantId: 't1',
      conversationId: 'c1',
      customerId: 'u1',
      note: 'Клієнт погодив чорновий монтаж: можна публікувати.',
      contactWords: 'Все супер, публікуйте 👍',
      mode: 'demo',
    });
    expect(result.committed.teamNotice).toEqual({ note: 'Клієнт погодив монтаж.', text: '📌 Клієнт пише' });
    expect(result.messages.map((m) => m.kind)).toEqual(['reply']);
    expect(demo.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ teamQuestions: { told: { note: 'Клієнт погодив монтаж.', recorded: true } } }),
    );

    const live = setup({ settings: AGENCY, botReplied: true, agent: telling });
    await live.run('live');
    expect(live.teamQuestions.tell).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live' }));

    const dry = setup({ settings: AGENCY, botReplied: true, agent: telling });
    const dryResult = await dry.run('dry_run');
    expect(dry.teamQuestions.tell).not.toHaveBeenCalled();
    expect(dryResult.committed.teamNotice).toBeUndefined();
    expect(dryResult.messages.map((m) => m.kind)).toEqual(['reply']);
    expect(dry.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ teamQuestions: { told: { note: 'Клієнт погодив чорновий монтаж: можна публікувати.', recorded: false } } }),
    );
  });

  it('commits no message beside a handoff, and none for a shop', async () => {
    const handedOff = setup({
      settings: AGENCY,
      botReplied: true,
      agent: agentResult({ reply: 'Передаю менеджеру.', effects: [TELL], handoff: { reason: 'needs_person', summaryForManager: null } }),
    });
    await handedOff.run('demo');
    expect(handedOff.teamQuestions.tell).not.toHaveBeenCalled();

    for (const mode of ['live', 'demo'] as const) {
      const shop = setup({ botReplied: true, agent: telling });
      await shop.run(mode);
      expect(shop.teamQuestions.tell).not.toHaveBeenCalled();
    }
  });

  it("drops the «передали» reply and hands off when the message can't be recorded, silently before the first reply", async () => {
    for (const tell of [null, new Error('db down')]) {
      const after = setup({ settings: AGENCY, botReplied: true, agent: telling, team: { tell } });
      const result = await after.run('demo');
      expect(result.handoff?.reason).toBe('team_notice_failed');
      expect(result.messages.map((m) => m.kind)).toEqual(['handoff_announce']);
      expect(result.committed.teamNotice).toBeUndefined();
    }
    const before = setup({ settings: AGENCY, agent: telling, team: { tell: null } });
    expect(await before.run('live')).toMatchObject({ status: 'silent', silentReason: 'failed_before_reply', messages: [] });
    expect(before.conversations.escalate).not.toHaveBeenCalled();
    expect(before.engagement.noticeFailure).toHaveBeenCalledWith(expect.objectContaining({ reason: 'team_notice_failed' }));
  });

  it('records the question and the message of one turn side by side', async () => {
    const both = agentResult({
      reply: 'Передали правки команді, а дату уточню.',
      effects: [TELL, { type: 'ask_team', about: 'contact', question: 'Коли буде монтаж?' }],
    });
    const t = setup({ settings: AGENCY, botReplied: true, agent: both });
    const result = await t.run('demo');
    expect(result.committed).toMatchObject({ teamQuestion: { number: 9 }, teamNotice: { note: 'Клієнт погодив монтаж.' } });
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        teamQuestions: {
          asked: { number: 9, about: 'contact', question: 'Чи ведемо LinkedIn?' },
          told: { note: 'Клієнт погодив монтаж.', recorded: true },
        },
      }),
    );
  });
});

describe('TurnRunner: a complaint is a silent handoff (stage 3e)', () => {
  const AGENCY = { profile: 'agency' };
  const complaint = (over: Partial<AgentTurnResult> = {}) =>
    agentResult({
      reply: 'Вибачте, передаю менеджеру.',
      handoff: { reason: 'complaint', summaryForManager: 'Незадоволена зірваними термінами.' },
      ...over,
    });

  it("sends nothing in any mode: not the model's text, the welcome line, «що входить» or the announce line", async () => {
    const details: StagedEffect = { type: 'send_text', purpose: 'service_details', key: 'tiktok', text: 'У ведення входить…' };
    for (const mode of ['live', 'demo', 'dry_run'] as const) {
      // A first reply: the welcome line would go out with anything else.
      const t = setup({ settings: AGENCY, agent: complaint({ effects: [details] }) });
      const result = await t.run(mode);
      expect(result).toMatchObject({ status: 'handed_off', handoff: { reason: 'complaint' }, messages: [] });
      expect(t.saved).toEqual([]);
      expect(t.leads.recordDetailsSent).not.toHaveBeenCalled();
      expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
        expect.objectContaining({ decision: 'handoff', handoffReason: 'complaint', messages: [] }),
      );
    }
  });

  it('still escalates live and notifies the team, and leaves demo unpaused', async () => {
    const live = setup({ settings: AGENCY, botReplied: true, agent: complaint() });
    await live.run('live');
    expect(live.conversations.escalate).toHaveBeenCalledWith('c1', 'complaint');
    expect(live.telegram.notifyHandoff.mock.calls[0][0]).toMatchObject({ reason: 'complaint', summary: 'Незадоволена зірваними термінами.' });
    // A complaint is no failure: nothing silent about it but the messages, and no notice to us.
    expect(live.engagement.noticeFailure).not.toHaveBeenCalled();

    const demo = setup({ settings: AGENCY, botReplied: true, agent: complaint() });
    await demo.run('demo');
    expect(demo.conversations.escalate).not.toHaveBeenCalled();
  });

  it("commits no message to the team beside a complaint, and doesn't mark the team's answer passed on", async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      team: { unrelayed: [{ id: 'q3', number: 3 }] },
      agent: complaint({ effects: [{ type: 'tell_team', note: 'Клієнт скаржиться.' }] }),
    });
    await t.run('demo');
    expect(t.teamQuestions.tell).not.toHaveBeenCalled();
    expect(t.teamQuestions.markRelayed).not.toHaveBeenCalled();
  });

  it("keeps the shop's complaint_or_return as it was: the reply and the announce line go out", async () => {
    const shop = setup({
      agent: agentResult({ reply: 'Шкода це чути.', handoff: { reason: 'complaint_or_return', summaryForManager: 'Повернення' } }),
    });
    const result = await shop.run('live');
    expect(result.messages.map((m) => m.kind)).toEqual(['welcome', 'reply', 'handoff_announce']);
    expect(shop.conversations.escalate).toHaveBeenCalledWith('c1', 'complaint_or_return');
    // Another agency reason still writes its reply and gets the line.
    const agency = setup({
      settings: AGENCY,
      botReplied: true,
      agent: agentResult({ reply: 'Договір надішле менеджер.', handoff: { reason: 'needs_person', summaryForManager: null } }),
    });
    expect((await agency.run('demo')).messages.map((m) => m.kind)).toEqual(['reply', 'handoff_announce']);
  });
});

describe('TurnRunner: hybrid mode, a reply held for approval (stage 6)', () => {
  const AGENCY = { profile: 'agency', operatingMode: 'hybrid', welcomeLine: null as string | null };
  const SUBMIT: StagedEffect = { type: 'submit_lead', briefId: 'b1' };
  const DETAILS: StagedEffect = { type: 'send_text', purpose: 'service_details', key: 'tiktok', text: 'Що входить у TikTok:\n— 12 відео' };
  const held = (extra: Parameters<TurnRunner['run']>[0] extends infer I ? Partial<I> : never = {}) => ({ hold: true, ...extra });

  it('keeps the reply as a draft: nothing saved, committed or sent, and the trace says draft', async () => {
    const t = setup({
      settings: AGENCY,
      agent: agentResult({ reply: 'Вітаю! Передали вашу заявку команді.', effects: [SUBMIT, DETAILS] }),
      history: [{ role: 'customer', text: 'Скільки коштує TikTok?' }],
    });
    const result = await t.run('live', held());
    expect(result).toMatchObject({ status: 'drafted', messages: [], handoff: null, draft: { id: 'd1', round: 0, card: 'card' } });
    expect(t.saved).toEqual([]);
    expect(t.leads.submit).not.toHaveBeenCalled();
    expect(t.telegram.notifyLead).not.toHaveBeenCalled();
    expect(t.replyDrafts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 't1',
        conversationId: 'c1',
        customerId: 'u1',
        mode: 'live',
        contactWords: 'Скільки коштує TikTok?',
        reply: 'Вітаю! Передали вашу заявку команді.',
        extras: ['Окремим повідомленням: «Що входить у TikTok:» і далі за списком.', 'Разом із відповіддю команда отримає заявку.'],
        replacesId: null,
        delaySeconds: null,
      }),
    );
    // What `sendDraft` commits later: the reply and the staged effects.
    const stored = t.replyDrafts.create.mock.calls[0][0].outcome as { reply: string; agentResult: AgentTurnResult };
    expect(stored.reply).toBe('Вітаю! Передали вашу заявку команді.');
    expect(stored.agentResult.effects).toEqual([SUBMIT, DETAILS]);
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'draft',
        draft: { id: 'd1', round: 0 },
        messages: [
          { kind: 'reply', text: 'Вітаю! Передали вашу заявку команді.' },
          { kind: 'service_details', text: 'Що входить у TikTok:\n— 12 відео' },
        ],
      }),
    );
  });

  it("draws the store's reply delay for the draft, and says when the welcome line would go first", async () => {
    const random = jest.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const t = setup({
        settings: { ...AGENCY, welcomeLine: 'Вітаю, з вами AI-асистент', agencyConfig: { engagement: { replyDelayMinutes: { min: 2, max: 15 } } } },
      });
      await t.run('live', held());
      const input = t.replyDrafts.create.mock.calls[0][0];
      expect(input.delaySeconds).toBe(120);
      expect(input.extras).toEqual(['Перед відповіддю піде вітальний рядок.']);
    } finally {
      random.mockRestore();
    }
  });

  it('sends the contact nothing for a handoff: the team is notified and answers', async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      agent: agentResult({ reply: 'Зараз покличу менеджера.', handoff: { reason: 'needs_person', summaryForManager: 'Просить людину' } }),
    });
    const result = await t.run('live', held());
    expect(result).toMatchObject({ status: 'handed_off', messages: [] });
    expect(t.saved).toEqual([]);
    expect(t.replyDrafts.create).not.toHaveBeenCalled();
    expect(t.conversations.escalate).toHaveBeenCalledWith('c1', 'needs_person');
    expect(t.telegram.notifyHandoff).toHaveBeenCalled();
  });

  it('commits a silent question to the team as in active mode: there is nothing to approve', async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      agent: agentResult({
        reply: null,
        effects: [{ type: 'ask_team', about: 'agency', question: 'Чи ведемо LinkedIn?' }],
        waiting: { reason: 'waiting_for_team' },
      }),
    });
    const result = await t.run('live', held());
    expect(result).toMatchObject({ status: 'silent', silentReason: 'waiting_for_team', messages: [] });
    expect(t.teamQuestions.ask).toHaveBeenCalled();
    expect(t.replyDrafts.create).not.toHaveBeenCalled();
  });

  it('says in the draft which team answers the reply passes on, and marks none passed on yet', async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      team: { unrelayed: [{ id: 'q3', number: 3 }] },
      history: [{ role: 'customer', text: 'Ви ведете LinkedIn?' }, { role: 'assistant', text: 'Уточнюємо.' }],
    });
    await t.run('live', held());
    expect(t.replyDrafts.create.mock.calls[0][0].extras).toEqual(['У відповіді: те, що команда відповіла на питання №3.']);
    expect(t.teamQuestions.markRelayed).not.toHaveBeenCalled();
  });

  it('a dry run holds nothing: learning mode drafts as before', async () => {
    const t = setup({ settings: { ...AGENCY, operatingMode: 'learning' } });
    expect((await t.run('dry_run', held())).status).toBe('replied');
    expect(t.replyDrafts.create).not.toHaveBeenCalled();
  });

  it("gives a rework the draft and the team's feedback, without asking again whom to answer", async () => {
    const t = setup({
      settings: AGENCY,
      drafts: { revision: { reply: 'Вітаю! Ведення TikTok від 18 000 грн.', feedback: ['без ціни', 'і коротше'], round: 1 } },
    });
    const result = await t.run('live', held({ revise: { draftId: 'd0' } }));
    expect(t.replyDrafts.revision).toHaveBeenCalledWith('t1', 'd0');
    expect(t.agent.runTurn).toHaveBeenCalledWith(
      expect.objectContaining({ teamFeedback: { draft: 'Вітаю! Ведення TikTok від 18 000 грн.', feedback: ['без ціни', 'і коротше'] } }),
    );
    // The team read the draft and wants a reply: the engagement rules aren't asked again.
    expect(t.engagement.decide).not.toHaveBeenCalled();
    expect(t.replyDrafts.create).toHaveBeenCalledWith(expect.objectContaining({ replacesId: 'd0' }));
    expect(result).toMatchObject({ status: 'drafted', draft: { round: 1 } });
  });

  it('gives every agency turn what the team said about earlier drafts here, apart from the rework\'s own; a shop none', async () => {
    const t = setup({ settings: AGENCY, botReplied: true, drafts: { earlier: ['без питань про стратегію'] } });
    await t.run('live', held());
    expect(t.replyDrafts.earlierFeedback).toHaveBeenCalledWith('t1', 'c1', []);
    expect(t.agent.runTurn).toHaveBeenCalledWith(expect.objectContaining({ earlierTeamFeedback: ['без питань про стратегію'] }));

    // A rework: the drafts of the reply being reworked carry its own feedback, so they are left out.
    const rework = setup({
      settings: AGENCY,
      drafts: { earlier: ['без питань про стратегію'], revision: { reply: 'Чернетка', feedback: ['коротше'], round: 1, chain: ['d0', 'd1'] } },
    });
    await rework.run('live', held({ revise: { draftId: 'd1' } }));
    expect(rework.replyDrafts.earlierFeedback).toHaveBeenCalledWith('t1', 'c1', ['d0', 'd1']);

    // Nothing said earlier: nothing passed.
    const quiet = setup({ settings: AGENCY, botReplied: true });
    await quiet.run('live', held());
    expect(quiet.agent.runTurn.mock.calls[0][0]).not.toHaveProperty('earlierTeamFeedback');

    const shop = setup({ botReplied: true });
    await shop.run('live');
    expect(shop.replyDrafts.earlierFeedback).not.toHaveBeenCalled();
  });

  it('drops a rework whose draft is gone, before or after the agent ran', async () => {
    const before = setup({ settings: AGENCY, drafts: { revision: null } });
    expect(await before.run('live', held({ revise: { draftId: 'd0' } }))).toMatchObject({ status: 'skipped', skipReason: 'draft_gone' });
    expect(before.agent.runTurn).not.toHaveBeenCalled();
    // The team tapped «Не надсилати» while the rework was being written.
    const after = setup({ settings: AGENCY, drafts: { created: null } });
    expect(await after.run('live', held({ revise: { draftId: 'd0' } }))).toMatchObject({ status: 'skipped', skipReason: 'draft_gone' });
    expect(after.saved).toEqual([]);
    // Nothing was kept, so the trace shows no reply.
    expect(after.traces.persistAgentTurn).toHaveBeenCalledWith(expect.objectContaining({ error: 'draft_gone', messages: [] }));
  });

  it('holds any live turn of a store in hybrid mode, whoever called it and whenever the store switched', async () => {
    // The manual reply API, or a turn that began while the store was still active: no `hold` was asked for.
    const t = setup({ settings: { ...AGENCY, operatingMode: 'active' }, modeNow: 'hybrid' });
    const result = await t.run('live');
    expect(result).toMatchObject({ status: 'drafted', messages: [] });
    expect(t.saved).toEqual([]);
    expect(t.replyDrafts.create).toHaveBeenCalled();
    // The owner's test chat and the simulator (demo) answer directly unless they ask to be held.
    const demo = setup({ settings: AGENCY, modeNow: 'hybrid' });
    expect((await demo.run('demo')).status).toBe('replied');
    expect(demo.replyDrafts.create).not.toHaveBeenCalled();
  });

  it("never answers live for a store in hybrid mode whose profile can't hold a reply", async () => {
    const shop = setup({ settings: { profile: 'shop', operatingMode: 'hybrid' } });
    expect(await shop.run('live')).toMatchObject({ status: 'skipped', skipReason: 'profile_not_live', messages: [] });
    expect(shop.agent.runTurn).not.toHaveBeenCalled();
  });

  it("sends the team what the contact added to their brief at once: the turn that reworks the draft wouldn't stage it again", async () => {
    const UPDATE: StagedEffect = { type: 'lead_update', briefId: 'b1', changes: { answers: { budget: '20 тис' } } as never };
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      agent: agentResult({ reply: 'Дякуємо, передали команді.', effects: [UPDATE, SUBMIT] }),
    });
    const result = await t.run('live', held());
    expect(result.status).toBe('drafted');
    await new Promise((r) => setImmediate(r));
    expect(t.telegram.notifyLeadUpdate).toHaveBeenCalledTimes(1);
    const input = t.replyDrafts.create.mock.calls[0][0];
    // The approved draft mustn't send the addition a second time; the lead itself still waits for the approval.
    expect((input.outcome as { agentResult: AgentTurnResult }).agentResult.effects).toEqual([SUBMIT]);
    expect(input.extras).toEqual(['Разом із відповіддю команда отримає заявку.', 'Картку заявки вже оновлено тим, що додав контакт.']);
    expect(t.leads.submit).not.toHaveBeenCalled();
    // Demo returns the addition instead of sending it.
    const demo = setup({ settings: AGENCY, botReplied: true, agent: agentResult({ reply: 'Дякуємо!', effects: [UPDATE] }) });
    expect((await demo.run('demo', held())).committed.leadUpdate).toBe('ADDED\n\nCARD');
  });
});

describe('TurnRunner.sendDraft: an approved draft goes out (stage 6)', () => {
  const AGENCY = { profile: 'agency', operatingMode: 'hybrid', welcomeLine: null as string | null };
  const SUBMIT: StagedEffect = { type: 'submit_lead', briefId: 'b1' };
  const claimed = (over: Record<string, unknown> = {}, mode: 'live' | 'demo' = 'live') => ({
    id: 'd1',
    mode,
    outcome: {
      reply: 'Вітаю! Передали вашу заявку команді.',
      agentResult: agentResult({ reply: 'Вітаю! Передали вашу заявку команді.', effects: [SUBMIT] }),
      focusMediaId: null,
      engagement: { answer: true, rule: 'screen', verdict: 'client' },
      relaying: [{ id: 'q3', number: 3 }],
      ...over,
    },
    approvedBy: 'Оля',
    round: 1,
    traceId: 'trace-of-draft',
  });

  it('commits it as a live turn would have: the message saved, the lead with the team, the answer marked passed on', async () => {
    const t = setup({ settings: AGENCY, botReplied: true, drafts: { claimed: claimed() } });
    const result = await t.sendDraft();
    expect(t.replyDrafts.claimForSend).toHaveBeenCalledWith('t1', 'd1');
    expect(result).toMatchObject({ status: 'replied', committed: { leadBriefId: 'b1', teamAnswersRelayed: [3] } });
    expect(result.messages.map((m) => m.text)).toEqual(['Вітаю! Передали вашу заявку команді.']);
    expect(t.saved.map((m) => m.text)).toEqual(['Вітаю! Передали вашу заявку команді.']);
    expect(t.leads.submit).toHaveBeenCalledWith('t1', 'b1');
    expect(t.teamQuestions.markRelayed).toHaveBeenCalledWith('t1', ['q3']);
    // The agent isn't run again, and its usage isn't counted twice: the draft's own trace holds it.
    expect(t.agent.runTurn).not.toHaveBeenCalled();
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'reply',
        agentResult: null,
        approval: { draftId: 'd1', by: 'Оля', round: 1, draftTraceId: 'trace-of-draft' },
      }),
    );
    // Live: the channel sends the messages and reports how it went.
    expect(t.replyDrafts.delivered).not.toHaveBeenCalled();
  });

  it('sends nothing when the draft is gone, or another run holds the conversation', async () => {
    const gone = setup({ settings: AGENCY });
    expect(await gone.sendDraft()).toMatchObject({ status: 'skipped', skipReason: 'draft_gone', messages: [] });
    expect(gone.saved).toEqual([]);
    const busy = setup({ settings: AGENCY, leaseFree: false, drafts: { claimed: claimed() } });
    expect((await busy.sendDraft()).status).toBe('busy');
    expect(busy.replyDrafts.claimForSend).not.toHaveBeenCalled();
  });

  it("holds a live turn's gates: a paused store, a manager in the chat and a withdrawn permission close the draft unsent", async () => {
    const cases: Array<[Parameters<typeof setup>[0], string, string]> = [
      [{ settings: { ...AGENCY, operatingMode: 'paused' } }, 'paused', 'paused'],
      [{ settings: AGENCY, status: ConversationStatus.HumanInControl }, 'manager', 'human_in_control'],
      [{ settings: { ...AGENCY, directReply: false } }, 'mode', 'no_permission'],
    ];
    for (const [opts, how, skipReason] of cases) {
      const t = setup({ ...opts, drafts: { claimed: claimed() } });
      expect(await t.sendDraft()).toMatchObject({ status: 'skipped', skipReason, messages: [] });
      expect(t.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', how);
      expect(t.saved).toEqual([]);
      expect(t.leads.submit).not.toHaveBeenCalled();
    }
  });

  it('closes the draft unsent when the plan lapsed or the conversation ended since it was drafted', async () => {
    const unpaid = setup({ settings: AGENCY, subscriptionActive: false, drafts: { claimed: claimed() } });
    expect(await unpaid.sendDraft()).toMatchObject({ status: 'skipped', skipReason: 'subscription_inactive' });
    expect(unpaid.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'mode');
    // The contact came back after the idle cut-off and writes in a new conversation.
    const ended = setup({ settings: AGENCY, status: ConversationStatus.Closed, drafts: { claimed: claimed() } });
    expect(await ended.sendDraft()).toMatchObject({ status: 'skipped', skipReason: 'draft_gone' });
    expect(ended.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'mode');
    expect(unpaid.saved).toEqual([]);
    expect(ended.saved).toEqual([]);
  });

  it('closes the draft paused when «/stop» arrived after it was claimed', async () => {
    const t = setup({ settings: AGENCY, stoppedMidTurn: true, drafts: { claimed: claimed() } });
    expect(await t.sendDraft()).toMatchObject({ status: 'skipped', skipReason: 'paused' });
    expect(t.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'paused');
    expect(t.saved).toEqual([]);
  });

  it('sends the contact nothing when committing it fails: a person takes over and the draft is marked failed', async () => {
    const t = setup({ settings: AGENCY, botReplied: true, leads: { submit: new Error('db down') }, drafts: { claimed: claimed() } });
    const result = await t.sendDraft();
    // Not even the handoff line: nothing reaches the contact without the team in hybrid mode.
    expect(result).toMatchObject({ status: 'handed_off', messages: [], handoff: { reason: 'lead_failed' } });
    expect(t.saved).toEqual([]);
    expect(t.conversations.escalate).toHaveBeenCalledWith('c1', 'lead_failed');
    expect(t.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'failed');
  });

  it('marks a demo draft sent itself: nothing leaves the system (the simulator)', async () => {
    const t = setup({ settings: { ...AGENCY, operatingMode: 'paused' }, botReplied: true, drafts: { claimed: claimed({}, 'demo') } });
    const result = await t.sendDraft();
    expect(result.status).toBe('replied');
    expect(result.committed.leadCard).toBe('CARD');
    expect(t.telegram.notifyLead).not.toHaveBeenCalled();
    expect(t.replyDrafts.delivered).toHaveBeenCalledWith('t1', 'd1', 'sent');
  });
});

describe('TurnRunner: a reminder to a quiet lead (stage 7)', () => {
  const AGENCY = { profile: 'agency', welcomeLine: null as string | null };
  const QUIET_SINCE = new Date('2026-12-13T10:00:00Z');
  const DUE = { id: 'f1', status: 'due' as const, quietSince: QUIET_SINCE };
  /** The agent asked and the contact went quiet: the agent's message is the last one. */
  const QUIET = [
    { role: 'customer', text: 'Скільки коштує ведення TikTok?' },
    { role: 'bot', text: 'Від 18 000 грн на місяць. Для якої ніші плануєте ролики?' },
  ];
  const REMINDER = agentResult({ reply: 'Підкажіть, будь ласка, для якої ніші плануєте ролики?' });

  it('never asks for a reminder for a shop, nor in a dry run: the agent’s own last message is still nothing to answer', async () => {
    const shop = setup({ history: QUIET, followUp: DUE });
    expect((await shop.run('live')).skipReason).toBe('nothing_to_answer');
    expect(shop.followUps.pending).not.toHaveBeenCalled();
    const dry = setup({ settings: AGENCY, history: QUIET, followUp: DUE });
    expect((await dry.run('dry_run')).skipReason).toBe('nothing_to_answer');
    expect(dry.followUps.pending).not.toHaveBeenCalled();
    const none = setup({ settings: AGENCY, history: QUIET, followUp: null });
    expect((await none.run('live')).skipReason).toBe('nothing_to_answer');
    expect(none.agent.runTurn).not.toHaveBeenCalled();
  });

  it('runs the turn after its own message when a reminder is due, tells the agent, sends it and records it sent', async () => {
    const t = setup({ settings: AGENCY, botReplied: true, history: QUIET, followUp: DUE, agent: REMINDER });
    const result = await t.run('live');
    expect(t.followUps.pending).toHaveBeenCalledWith('t1', 'c1', false);
    expect(t.agent.runTurn.mock.calls[0][0]).toMatchObject({ followUp: { quietSince: QUIET_SINCE } });
    expect(result).toMatchObject({ status: 'replied' });
    expect(t.saved.map((m) => m.text)).toEqual(['Підкажіть, будь ласка, для якої ніші плануєте ролики?']);
    expect(t.followUps.settle).toHaveBeenCalledWith('f1', { status: 'sent', traceId: result.traceId });
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'reply', followUp: { id: 'f1', quietSince: QUIET_SINCE.toISOString() } }),
    );
  });

  it('drops a reminder the contact overtook: their message is answered as usual', async () => {
    const t = setup({ settings: AGENCY, botReplied: true, followUp: DUE });
    await t.run('live');
    expect(t.followUps.settle).toHaveBeenCalledWith('f1', { status: 'cancelled', reason: 'contact_wrote' });
    expect(t.agent.runTurn.mock.calls[0][0]).not.toHaveProperty('followUp');
  });

  it('records the agent’s choice to send none', async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      history: QUIET,
      followUp: DUE,
      agent: agentResult({ reply: null, silence: { reason: 'no_reminder' } }),
    });
    const result = await t.run('live');
    expect(result).toMatchObject({ status: 'silent', silentReason: 'no_reminder', messages: [] });
    expect(t.followUps.settle).toHaveBeenCalledWith('f1', { status: 'silent', reason: 'no_reminder', traceId: result.traceId });
  });

  it('records a reminder the engagement rules silenced (a contact muted since)', async () => {
    const t = setup({
      settings: AGENCY,
      history: QUIET,
      followUp: DUE,
      engagement: { answer: false, rule: 'muted', silentReason: 'muted' },
    });
    const result = await t.run('live');
    expect(result.status).toBe('silent');
    expect(t.followUps.settle).toHaveBeenCalledWith('f1', { status: 'silent', reason: 'muted', traceId: result.traceId });
    expect(t.traces.persistAgentTurn).toHaveBeenCalledWith(expect.objectContaining({ followUp: { id: 'f1', quietSince: QUIET_SINCE.toISOString() } }));
  });

  it('sends nothing at all when the reminder turn hands off or fails: no handoff line, no escalation, no notice', async () => {
    const cases = [
      agentResult({ reply: 'Передаю колезі.', handoff: { reason: 'lost_context', summaryForManager: null } }),
      agentResult({ reply: null, handoff: { reason: 'ungrounded_reply', summaryForManager: null } }),
      new Error('model down'),
    ];
    for (const agent of cases) {
      const t = setup({ settings: AGENCY, botReplied: true, agentReplied: true, history: QUIET, followUp: DUE, agent });
      const result = await t.run('live');
      expect(result).toMatchObject({ status: 'silent', silentReason: 'reminder_failed', messages: [], handoff: null });
      expect(t.saved).toEqual([]);
      expect(t.conversations.escalate).not.toHaveBeenCalled();
      expect(t.engagement.noticeFailure).not.toHaveBeenCalled();
      expect(t.followUps.settle).toHaveBeenCalledWith('f1', { status: 'failed', reason: 'reminder_failed', traceId: result.traceId });
    }
  });

  it('sends nothing when a commit in the reminder turn fails', async () => {
    const t = setup({
      settings: AGENCY,
      botReplied: true,
      agentReplied: true,
      history: QUIET,
      followUp: DUE,
      agent: agentResult({ reply: 'Передали вашу заявку команді.', effects: [{ type: 'submit_lead', briefId: 'b1' }] }),
      leads: { submit: new Error('db down') },
    });
    const result = await t.run('live');
    expect(result).toMatchObject({ status: 'silent', silentReason: 'reminder_failed' });
    expect(t.saved).toEqual([]);
    expect(t.conversations.escalate).not.toHaveBeenCalled();
  });

  it('holds the reminder as a draft in hybrid mode, carrying the reminder for when it is sent', async () => {
    const t = setup({ settings: { ...AGENCY, operatingMode: 'hybrid' }, botReplied: true, history: QUIET, followUp: DUE, agent: REMINDER });
    const result = await t.run('live', { hold: true });
    expect(result).toMatchObject({ status: 'drafted', draft: { id: 'd1' } });
    const stored = t.replyDrafts.create.mock.calls[0][0].outcome as { followUpId: string };
    expect(stored.followUpId).toBe('f1');
    // The card says it is a reminder; approved, it goes at once: it answers no message of the contact's.
    expect(t.replyDrafts.create).toHaveBeenCalledWith(expect.objectContaining({ quietSince: QUIET_SINCE, delaySeconds: null }));
    expect(t.followUps.settle).toHaveBeenCalledWith('f1', { status: 'drafted', traceId: result.traceId, draftId: 'd1' });
  });

  it('reworks a reminder draft: the drafted reminder is what the turn is for', async () => {
    const t = setup({
      settings: { ...AGENCY, operatingMode: 'hybrid' },
      botReplied: true,
      history: QUIET,
      followUp: { ...DUE, status: 'drafted' },
      agent: REMINDER,
    });
    const result = await t.run('live', { hold: true, revise: { draftId: 'd0' } });
    expect(t.followUps.pending).toHaveBeenCalledWith('t1', 'c1', true);
    expect(result.status).toBe('drafted');
    expect(t.agent.runTurn.mock.calls[0][0]).toMatchObject({ followUp: { quietSince: QUIET_SINCE }, teamFeedback: expect.any(Object) });
  });

  it('records a reminder draft sent once the team approved it', async () => {
    const t = setup({
      settings: { ...AGENCY, operatingMode: 'hybrid' },
      botReplied: true,
      drafts: {
        claimed: {
          id: 'd1',
          mode: 'live',
          outcome: { reply: 'Підкажіть, для якої ніші?', agentResult: REMINDER, focusMediaId: null, engagement: null, relaying: [], followUpId: 'f1' },
          approvedBy: 'Оля',
          round: 0,
          traceId: 'trace-of-draft',
        },
      },
    });
    const result = await t.sendDraft();
    expect(result.status).toBe('replied');
    expect(t.followUps.settle).toHaveBeenCalledWith('f1', { status: 'sent', traceId: result.traceId });
  });
});
