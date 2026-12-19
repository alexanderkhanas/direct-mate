import { DEMO_AGENCY_CONFIG } from '../../../scripts/seed/knowledge/demo-agency';
import type { AgentHistoryEntry } from '../../agent/agent.types';
import {
  CLIENT_NOTE,
  ENGAGED_NOTE,
  EngagementService,
  MAX_ENGAGE_QUESTIONS_PER_DAY,
  MAX_OWNERSHIP_QUESTIONS_PER_DAY,
  answeredOwnershipText,
  type EngagementDecision,
  type EngagementTurn,
  type ManagerReply,
} from './engagement.service';
import type { ScreenResult } from './engagement-screen';

const CUSTOMER = '6f1c2b1e-8a43-4c5e-9f0a-1b2c3d4e5f60';
const AGENCY = { ...structuredClone(DEMO_AGENCY_CONFIG), engagement: { neverAnswer: ['@olya_team'] } };
/** Who tapped a button, as Telegram tells the handler. */
const VIKTORIIA = { by: 'Вікторія' };
/** The ownership question as the chat shows it when someone taps it. */
const QUESTION = [
  '👤 Менеджер відповів контакту Олена @olena.cafe',
  'Цей чат завжди вестиме менеджер?',
  '',
  'Без відповіді AI-агент мовчатиме в цьому чаті 6 год після останнього повідомлення менеджера.',
  '',
  'https://platform.directmate.app/conversations/c1',
].join('\n');

interface Options {
  facts?: { username?: string | null; agent_standing?: string | null; agent_standing_reason?: string | null; replied?: boolean; asked_team?: boolean } | null;
  screen?: Partial<ScreenResult>;
  brief?: { status: string } | null;
  earlier?: { status: string } | null;
  /** The claim of «Відповідати цьому контакту?» succeeds. */
  claim?: boolean;
  /** Chats that got the question. */
  sent?: number;
  /** The tapped contact's store, or null for an unknown contact. */
  tapTenant?: string | null;
  /** That store's timezone (null: none set). */
  tapTimezone?: string | null;
  chats?: string[];
  cleared?: boolean;
  existing?: { reason: string | null } | null;
  contacts?: unknown[];
  /** The contact a manager replied to (stage 3b), or null for an unknown one. */
  replied?: { username?: string | null; agent_standing?: string | null } | null;
  /** The claim of «Цей чат завжди вестиме менеджер?» succeeds. */
  ownClaim?: boolean;
  /** The contact's latest conversation was in the manager's pause, so «Ні» released it. */
  released?: boolean;
  /** Stage 5a: the contact's background, and what the read on first contact did. */
  background?: Record<string, unknown> | null;
  backgroundError?: boolean;
  firstContact?: { status: string; kind?: string; error?: string; reason?: string };
}

function setup(opts: Options = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: s, params });
      if (s.includes('AS replied')) return opts.facts === null ? [] : [{ username: 'olena.cafe', agent_standing: null, agent_standing_reason: null, replied: false, ...opts.facts }];
      if (s.startsWith('UPDATE customers cu SET engage_asked_at = now()')) {
        return opts.claim === false ? [[], 0] : [[{ id: CUSTOMER, username: 'olena.cafe', full_name: 'Олена' }], 1];
      }
      if (s.startsWith('SELECT cu.tenant_id, t.timezone FROM customers cu JOIN tenants t')) {
        return opts.tapTenant === null ? [] : [{ tenant_id: opts.tapTenant ?? 't1', timezone: opts.tapTimezone === undefined ? 'Europe/Kyiv' : opts.tapTimezone }];
      }
      if (s.startsWith('UPDATE conversations c SET reply_due_at')) return [[{ id: 'c1' }], 1];
      if (s.startsWith('SELECT name, slug FROM tenants')) return [{ name: 'Пробний кадр', slug: 'demo-agency' }];
      if (s.startsWith('UPDATE customers SET agent_standing = NULL')) return opts.cleared === false ? [[], 0] : [[{ id: CUSTOMER }], 1];
      if (s.startsWith('SELECT agent_standing_reason AS reason')) return opts.existing === null ? [] : [opts.existing ?? { reason: 'never_answer_list' }];
      if (s.includes('cu.agent_standing IS NOT NULL')) return opts.contacts ?? [];
      if (s.startsWith('SELECT username, agent_standing FROM customers')) {
        return opts.replied === null ? [] : [{ username: 'olena.cafe', agent_standing: null, ...opts.replied }];
      }
      if (s.startsWith('UPDATE customers cu SET ownership_asked_at = now()')) {
        return opts.ownClaim === false ? [[], 0] : [[{ id: CUSTOMER, username: 'olena.cafe', full_name: 'Олена' }], 1];
      }
      if (s.startsWith('UPDATE conversations c SET status')) return opts.released === false ? [[], 0] : [[{ id: 'c1' }], 1];
      if (s.startsWith('SELECT 1 FROM messages')) return [];
      return [[], 1];
    }),
  };
  const telegram = {
    onCallback: jest.fn(),
    askTenant: jest.fn(async (_tenantId: string, _question: { text: string; buttons: unknown[] }) => opts.sent ?? 1),
    chatIdsFor: jest.fn(async () => opts.chats ?? ['111']),
    notifyPlatform: jest.fn(async (_text: string) => undefined),
  };
  const leads = {
    current: jest.fn(async () => opts.brief ?? null),
    earlierSubmitted: jest.fn(async () => opts.earlier ?? null),
  };
  const screen = {
    classify: jest.fn(async (_input: Record<string, unknown>): Promise<ScreenResult> => ({ verdict: 'client', model: 'mini', ms: 420, ...opts.screen })),
  };
  const config = { get: (key: string) => (key === 'admin.baseUrl' ? 'https://platform.directmate.app/' : undefined) };
  const backgrounds = {
    forContact: jest.fn(async () => {
      if (opts.backgroundError) throw new Error('db down');
      return opts.background ?? null;
    }),
  };
  const firstContact = { ensure: jest.fn(async () => opts.firstContact ?? { status: 'skipped', reason: 'checked' }) };
  const service = new EngagementService(
    dataSource as never,
    telegram as never,
    leads as never,
    screen as never,
    config as never,
    backgrounds as never,
    firstContact as never,
  );
  const writes = () => queries.filter((q) => q.sql.startsWith('UPDATE customers SET agent_standing = $3'));
  return { service, queries, telegram, leads, screen, writes, backgrounds, firstContact };
}

const history = (...texts: string[]): AgentHistoryEntry[] => texts.map((text) => ({ role: 'customer', text }));
const turn = (over: Partial<EngagementTurn> = {}): EngagementTurn => ({
  tenantId: 't1',
  conversationId: 'c1',
  customerId: CUSTOMER,
  mode: 'live',
  history: history('Скільки коштує ведення тікток?'),
  settings: { tenantName: 'Пробний кадр (demo)', agencyConfig: AGENCY },
  ...over,
});

/** A background as the setup's read keeps it (stage 5a). */
const BACKGROUND = {
  id: 'bg-1',
  externalUserId: 'igsid-1',
  username: 'olena.cafe',
  kind: 'client',
  stage: 'offer_made',
  waitingOn: 'contact',
  lastFrom: 'agency',
  summary: 'Кавʼярня, хочуть TikTok; агенція назвала від 18 000 грн.',
  agreed: [],
  open: [],
  lastMessageAt: new Date('2026-11-01T10:00:00Z'),
  readAt: new Date('2026-12-06T10:00:00Z'),
  source: 'batch',
  messagesRead: 12,
};
const agencyTurn = (over: Partial<EngagementTurn> = {}): EngagementTurn =>
  turn({
    source: 'instagram',
    settings: { tenantName: 'Пробний кадр (demo)', agencyConfig: AGENCY, profile: 'agency', timezone: 'Europe/Kyiv' },
    ...over,
  });

describe('EngagementService.decide: what happened before the agent joined (stage 5a)', () => {
  it('reads on first contact, gives the screen the background, and records both for the trace', async () => {
    const t = setup({ background: BACKGROUND, firstContact: { status: 'read', kind: 'client' } });
    const decision = await t.service.decide(agencyTurn());

    expect(t.firstContact.ensure).toHaveBeenCalledWith({
      tenantId: 't1',
      customerId: CUSTOMER,
      mode: 'live',
      source: 'instagram',
      timezone: 'Europe/Kyiv',
      agency: { name: 'Пробний кадр (demo)', services: expect.arrayContaining([expect.any(String)]) },
    });
    expect(t.backgrounds.forContact).toHaveBeenCalledWith('t1', CUSTOMER);
    expect(t.screen.classify.mock.calls[0][0].background).toBe(BACKGROUND);
    expect(decision).toMatchObject({
      answer: true,
      rule: 'screen',
      background: { id: 'bg-1', kind: 'client', stage: 'offer_made', source: 'batch', readAt: '2026-12-06T10:00:00.000Z' },
      firstContact: { status: 'read', ms: expect.any(Number) },
    });
  });

  it('reads nothing for a turn the rules silence', async () => {
    const t = setup({ facts: { agent_standing: 'mute', agent_standing_reason: 'team_no' }, background: BACKGROUND });
    await expect(t.service.decide(agencyTurn())).resolves.toMatchObject({ answer: false, rule: 'muted' });
    expect(t.firstContact.ensure).not.toHaveBeenCalled();
    expect(t.backgrounds.forContact).not.toHaveBeenCalled();
    expect((await setup({ background: BACKGROUND }).service.decide(agencyTurn({ history: history('👍') })))).not.toHaveProperty('background');
  });

  it('a turn the rules answer gets the background too, without the screen', async () => {
    const t = setup({ facts: { replied: true }, background: BACKGROUND });
    const decision = await t.service.decide(agencyTurn());
    expect(t.screen.classify).not.toHaveBeenCalled();
    expect(decision).toMatchObject({ answer: true, rule: 'replied_before', background: { id: 'bg-1' } });
    expect(decision).not.toHaveProperty('firstContact');
  });

  it('a silent screen verdict keeps the background on the trace', async () => {
    const t = setup({ background: { ...BACKGROUND, kind: 'team', stage: null, summary: null }, screen: { verdict: 'team' } });
    await expect(t.service.decide(agencyTurn())).resolves.toMatchObject({
      answer: false,
      verdict: 'team',
      background: { kind: 'team' },
    });
  });

  it("reads nothing for a store whose profile keeps no backgrounds", async () => {
    const t = setup({ background: BACKGROUND });
    const decision = await t.service.decide(turn());
    expect(t.firstContact.ensure).not.toHaveBeenCalled();
    expect(t.backgrounds.forContact).not.toHaveBeenCalled();
    expect(t.screen.classify.mock.calls[0][0].background).toBeNull();
    expect(decision).not.toHaveProperty('background');
  });

  it("a background that can't be loaded leaves the turn as it was", async () => {
    const t = setup({ backgroundError: true });
    await expect(t.service.decide(agencyTurn())).resolves.toMatchObject({ answer: true, rule: 'screen', verdict: 'client' });
    expect(t.screen.classify.mock.calls[0][0].background).toBeNull();
  });
});

describe('EngagementService.decide', () => {
  it("reads the contact's standing, name and whether the agent replied here in one query, inside the store", async () => {
    const t = setup({ facts: { replied: true } });
    expect(await t.service.decide(turn())).toEqual({ answer: true, rule: 'replied_before' });
    expect(t.queries[0].params).toEqual([CUSTOMER, 't1', 'c1', 'assistant']);
    expect(t.queries[0].sql).toContain("delivery_status IS DISTINCT FROM 'failed'");
    expect(t.queries[0].sql).toContain('cu.tenant_id = $2');
    expect(t.screen.classify).not.toHaveBeenCalled();
  });

  it('answers without the screen once the agent asked its team here, though it sent nothing yet (3f)', async () => {
    const t = setup({ facts: { asked_team: true } });
    expect(await t.service.decide(turn())).toEqual({ answer: true, rule: 'asked_team' });
    expect(t.queries[0].sql).toContain('EXISTS (SELECT 1 FROM team_questions q WHERE q.conversation_id = $3 AND q.tenant_id = $2) AS asked_team');
    expect(t.screen.classify).not.toHaveBeenCalled();
  });

  it('tells the agent when the team said to answer this contact, whichever rule let the turn through (3b)', async () => {
    const engaged = setup({ facts: { agent_standing: 'engage', agent_standing_reason: 'manager_released' } });
    expect(await engaged.service.decide(turn())).toEqual({ answer: true, rule: 'engaged', note: ENGAGED_NOTE });
    // The agent had replied here before a manager wrote: rule 3 decides, the team's word still reaches the agent.
    const repliedBefore = setup({ facts: { agent_standing: 'engage', agent_standing_reason: 'team_yes', replied: true } });
    expect(await repliedBefore.service.decide(turn())).toEqual({ answer: true, rule: 'replied_before', note: ENGAGED_NOTE });
    // Since 3e the agent no longer goes silent where a manager works, so the note needn't undo that.
    expect(ENGAGED_NOTE).not.toContain('stay_silent');
    expect(ENGAGED_NOTE).toContain('also in a chat where a manager has written');
    // Since 3c what a manager arranged is checked with the team, not left for the manager to confirm.
    expect(ENGAGED_NOTE).toContain('ask the team (ask_team, about the contact)');
    expect(ENGAGED_NOTE).not.toContain('say the manager will confirm');

    const plain = setup({ facts: { replied: true } });
    expect((await plain.service.decide(turn())).note).toBeUndefined();
    const listed = setup({ facts: { username: 'Olya_Team', agent_standing: 'engage', agent_standing_reason: 'team_yes' } });
    expect(await listed.service.decide(turn())).toEqual({ answer: false, rule: 'never_answer_list', silentReason: 'never_answer_list' });
  });

  it('writes the mute the never-answer list makes, and lifts it once the name is off the list', async () => {
    const listed = setup({ facts: { username: 'Olya_Team' } });
    expect(await listed.service.decide(turn())).toEqual({ answer: false, rule: 'never_answer_list', silentReason: 'never_answer_list' });
    expect(listed.writes().map((w) => w.params)).toEqual([[CUSTOMER, 't1', 'mute', 'never_answer_list']]);

    const lifted = setup({ facts: { agent_standing: 'mute', agent_standing_reason: 'never_answer_list' } });
    await lifted.service.decide(turn());
    expect(lifted.writes().map((w) => w.params)).toEqual([[CUSTOMER, 't1', null, null]]);
    expect(lifted.screen.classify).toHaveBeenCalled();
  });

  it('silences an invalid config without the screen, with what does not parse for the trace', async () => {
    const t = setup();
    const decision = await t.service.decide(turn({ settings: { tenantName: 'X', agencyConfig: { services: [] } } }));
    expect(decision).toEqual({
      answer: false,
      rule: 'config_invalid',
      silentReason: 'config_invalid',
      detail: expect.stringContaining('services'),
    });
    expect(t.screen.classify).not.toHaveBeenCalled();
    expect((await setup().service.decide(turn({ settings: { tenantName: 'X', agencyConfig: null } }))).detail).toBe(
      'flow_config.agency is missing',
    );
  });

  it("asks the screen with the agency's services and whether the request is already with the team", async () => {
    const t = setup({ earlier: { status: 'submitted' } });
    expect(await t.service.decide(turn())).toEqual({ answer: true, rule: 'screen', verdict: 'client', screen: { model: 'mini', ms: 420 } });
    expect(t.leads.current).toHaveBeenCalledWith({ tenantId: 't1', conversationId: 'c1', customerId: CUSTOMER });
    const input = t.screen.classify.mock.calls[0][0] as { agencyName: string; services: Array<{ title: string }>; requestWithTeam: boolean };
    expect(input.agencyName).toBe('Пробний кадр (demo)');
    expect(input.services[0]).toEqual({ title: 'Ведення TikTok', aliases: expect.arrayContaining(['тікток']) });
    expect(input.requestWithTeam).toBe(true);

    const submittedHere = setup({ brief: { status: 'submitted' } });
    await submittedHere.service.decide(turn());
    expect((submittedHere.screen.classify.mock.calls[0][0] as { requestWithTeam: boolean }).requestWithTeam).toBe(true);
    const collecting = setup({ brief: { status: 'collecting' } });
    await collecting.service.decide(turn());
    expect((collecting.screen.classify.mock.calls[0][0] as { requestWithTeam: boolean }).requestWithTeam).toBe(false);
  });

  it("answers the screen's client, job seeker and vendor, silences the rest with the verdict, and a failure as screen_failed", async () => {
    for (const verdict of ['job_seeker', 'vendor'] as const) {
      expect((await setup({ screen: { verdict } }).service.decide(turn())).answer).toBe(true);
    }
    for (const verdict of ['team', 'personal', 'spam', 'unclear'] as const) {
      expect(await setup({ screen: { verdict } }).service.decide(turn())).toEqual({
        answer: false,
        rule: 'screen',
        verdict,
        silentReason: verdict,
        screen: { model: 'mini', ms: 420 },
      });
    }
    expect(await setup({ screen: { verdict: null, error: 'timeout' } }).service.decide(turn())).toEqual({
      answer: false,
      rule: 'screen',
      silentReason: 'screen_failed',
      screen: { model: 'mini', ms: 420, error: 'timeout' },
    });
  });

  it("answers a current client (3e) with a note that the agent helps rather than sells; the team stays silent", async () => {
    expect(await setup({ screen: { verdict: 'client_in_work' } }).service.decide(turn())).toEqual({
      answer: true,
      rule: 'screen',
      verdict: 'client_in_work',
      screen: { model: 'mini', ms: 420 },
      note: CLIENT_NOTE,
    });
    expect(CLIENT_NOTE).toContain('«Current clients»');
    expect(CLIENT_NOTE).toContain("don't sell to them");
    // Only a current client gets the note; a prospective one is worked as a lead.
    expect((await setup({ screen: { verdict: 'client' } }).service.decide(turn())).note).toBeUndefined();
    expect(await setup({ screen: { verdict: 'team' } }).service.decide(turn())).toMatchObject({ answer: false, silentReason: 'team' });
  });
});

describe('EngagementService: «Відповідати цьому контакту?»', () => {
  // The screen silenced them and read that the new messages ask about the agency's services.
  const silenced: EngagementDecision = {
    answer: false,
    rule: 'screen',
    verdict: 'unclear',
    silentReason: 'unclear',
    screen: { model: 'mini', ms: 420, asksAboutServices: true },
  };

  it('asks the store\'s chats about a silenced live contact who asks a price, claimed once a week and within the daily cap', async () => {
    const t = setup();
    expect(await t.service.maybeAskTeam(turn(), silenced)).toBe(true);
    const claim = t.queries.find((q) => q.sql.startsWith('UPDATE customers cu SET engage_asked_at = now()'))!;
    expect(claim.params).toEqual([CUSTOMER, 't1', 7, MAX_ENGAGE_QUESTIONS_PER_DAY]);
    expect(claim.sql).toContain('cu.agent_standing IS NULL');
    expect(claim.sql).toContain("q.engage_asked_at > now() - interval '1 day'");
    expect(t.telegram.askTenant).toHaveBeenCalledWith('t1', {
      text: [
        '🤔 AI-агент промовчав',
        '👤 Олена @olena.cafe',
        '💬 «Скільки коштує ведення тікток?»',
        '',
        'Схоже на запит про послуги, але AI-агент не певен, що це новий клієнт. Відповідати цьому контакту?',
        '',
        'https://platform.directmate.app/conversations/c1',
      ].join('\n'),
      buttons: [
        { text: 'Так, відповідати', data: `eg:y:${CUSTOMER}` },
        { text: 'Ні, не відповідати', data: `eg:n:${CUSTOMER}` },
      ],
    });
  });

  it('asks after a failed screen whatever was written: a failure is no reason to lose a lead', async () => {
    const failed: EngagementDecision = { answer: false, rule: 'screen', silentReason: 'screen_failed', screen: { model: 'mini', ms: 15000, error: 'timeout' } };
    expect(await setup().service.maybeAskTeam(turn({ history: history('Цікавить рекламний ролик') }), failed)).toBe(true);
    expect(await setup().service.maybeAskTeam(turn({ history: history('Оль, завтра зйомка о 10') }), failed)).toBe(true);
  });

  it('cuts what they wrote to 300 characters', async () => {
    const t = setup();
    await t.service.maybeAskTeam(turn({ history: history(`Яка ціна? ${'б'.repeat(400)}`) }), silenced);
    const text = t.telegram.askTenant.mock.calls[0][1].text;
    expect(text).toContain(`💬 «Яка ціна? ${'б'.repeat(290)}…»`);
  });

  it("asks nothing for spam, an answered turn, a rule other than the screen, a turn that is not live, or messages the screen read as not about the services", async () => {
    const cases: Array<[EngagementTurn, EngagementDecision]> = [
      [turn(), { answer: false, rule: 'screen', verdict: 'spam', silentReason: 'spam' }],
      [turn(), { answer: true, rule: 'screen', verdict: 'client' }],
      [turn(), { answer: false, rule: 'muted', silentReason: 'muted' }],
      [turn({ mode: 'dry_run' }), silenced],
      [turn({ mode: 'demo' }), silenced],
      // What the messages ask is the screen's reading: the same words with its «no» ask nothing, «Яка ціна?» included.
      [turn({ history: history('Яка ціна?') }), { ...silenced, screen: { model: 'mini', ms: 420, asksAboutServices: false } }],
      [turn(), { ...silenced, screen: { model: 'mini', ms: 420 } }],
    ];
    for (const [given, decision] of cases) {
      const t = setup();
      expect(await t.service.maybeAskTeam(given, decision)).toBe(false);
      expect(t.queries).toHaveLength(0);
      expect(t.telegram.askTenant).not.toHaveBeenCalled();
    }
  });

  it('sends nothing when the claim fails (asked this week, a standing, or the cap), and undoes a claim no chat got', async () => {
    const claimed = setup({ claim: false });
    expect(await claimed.service.maybeAskTeam(turn(), silenced)).toBe(false);
    expect(claimed.telegram.askTenant).not.toHaveBeenCalled();

    const nobody = setup({ sent: 0 });
    expect(await nobody.service.maybeAskTeam(turn(), silenced)).toBe(false);
    const undo = nobody.queries.find((q) => q.sql.startsWith('UPDATE customers SET engage_asked_at = NULL'));
    expect(undo?.params).toEqual([CUSTOMER, 't1']);
  });
});

describe('EngagementService: taps', () => {
  it('registers its «eg» prefix with Telegram', () => {
    const t = setup();
    t.service.onModuleInit();
    expect(t.telegram.onCallback).toHaveBeenCalledWith('eg', expect.any(Function));
  });

  it('mutes on «Не лід» and «Ні», answers on «Так», each with its code and a line quoting the button, who tapped and when', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-19T12:40:00Z') });
    try {
      const undo = 'Повернути: Налаштування → Контакти → «Кому AI-агент не відповідає».';
      const cases = [
        ['m', 'mute', 'team_not_lead', `🔇 «Не лід — не відповідати» (Вікторія, 14:40). AI-агент більше не відповідатиме цьому контакту. ${undo}`],
        ['n', 'mute', 'team_no', `🔇 Відповідь: «Ні, не відповідати» (Вікторія, 14:40). AI-агент не відповідатиме цьому контакту. ${undo}`],
        ['y', 'engage', 'team_yes', '✅ Відповідь: «Так, відповідати» (Вікторія, 14:40). AI-агент відповідатиме цьому контакту.'],
      ] as const;
      for (const [action, standing, reason, line] of cases) {
        const t = setup();
        expect(await t.service.answerTap(`eg:${action}:${CUSTOMER}`, '111', VIKTORIIA)).toBe(line);
        expect(t.writes().map((w) => w.params)).toEqual([[CUSTOMER, 't1', standing, reason]]);
        expect(t.telegram.chatIdsFor).toHaveBeenCalledWith('t1');
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it("gives the time in the store's timezone (Kyiv when it has none), and only the time when Telegram gave no name", async () => {
    jest.useFakeTimers({ now: new Date('2026-12-19T12:40:00Z') });
    try {
      const london = setup({ tapTimezone: 'Europe/London' });
      expect(await london.service.answerTap(`eg:y:${CUSTOMER}`, '111', { by: '@max' })).toBe(
        '✅ Відповідь: «Так, відповідати» (@max, 12:40). AI-агент відповідатиме цьому контакту.',
      );
      const none = setup({ tapTimezone: null });
      expect(await none.service.answerTap(`eg:y:${CUSTOMER}`, '111', { by: null })).toBe(
        '✅ Відповідь: «Так, відповідати» (14:40). AI-агент відповідатиме цьому контакту.',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('on «Так» re-arms the reply of their latest Instagram conversation, only while their last message is under 24 hours old', async () => {
    const t = setup();
    await t.service.answerTap(`eg:y:${CUSTOMER}`, '111', VIKTORIIA);
    const rearm = t.queries.find((q) => q.sql.startsWith('UPDATE conversations c SET reply_due_at = now()'))!;
    expect(rearm.params).toEqual(['t1', CUSTOMER, 'active', 'user']);
    expect(rearm.sql).toContain("channel = 'instagram'");
    expect(rearm.sql).toContain("m.created_at > now() - interval '24 hours'");
    expect(rearm.sql).toContain('ORDER BY m.created_at DESC, m.id DESC LIMIT 1');

    const no = setup();
    await no.service.answerTap(`eg:n:${CUSTOMER}`, '111', VIKTORIIA);
    expect(no.queries.some((q) => q.sql.includes('reply_due_at'))).toBe(false);
  });

  it("ignores a tap from a chat the contact's store didn't connect, an unknown contact and a stranger's button", async () => {
    const otherChat = setup({ chats: ['111'] });
    expect(await otherChat.service.answerTap(`eg:m:${CUSTOMER}`, '999', VIKTORIIA)).toBeNull();
    expect(otherChat.writes()).toHaveLength(0);

    const unknown = setup({ tapTenant: null });
    expect(await unknown.service.answerTap(`eg:m:${CUSTOMER}`, '111', VIKTORIIA)).toBeNull();
    expect(unknown.writes()).toHaveLength(0);

    const garbage = setup();
    expect(await garbage.service.answerTap('eg:x:not-an-id', '111', VIKTORIIA)).toBeNull();
    expect(garbage.queries).toHaveLength(0);
  });

  it('names whoever tapped a second time (two people at once): the same standing, their own line', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-19T12:40:00Z') });
    try {
      const t = setup();
      await t.service.answerTap(`eg:n:${CUSTOMER}`, '111', VIKTORIIA);
      expect(await t.service.answerTap(`eg:n:${CUSTOMER}`, '111', { by: 'Макс' })).toContain('«Ні, не відповідати» (Макс, 14:40)');
      expect(t.writes().map((w) => w.params[2])).toEqual(['mute', 'mute']);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('EngagementService: a manager in the chat (stage 3b)', () => {
  const HOUR = 60 * 60 * 1000;
  const reply = (over: Partial<ManagerReply['settings']> = {}): ManagerReply => ({
    tenantId: 't1',
    conversationId: 'c1',
    customerId: CUSTOMER,
    settings: { agencyConfig: AGENCY, operatingMode: 'learning', ...over },
  });

  it("pauses the agent for the store's hours (6 by default) and asks the team once whether a manager always handles the chat", async () => {
    const t = setup();
    expect(await t.service.managerReplied(reply())).toEqual({ pauseMs: 6 * HOUR, asked: true });

    const claim = t.queries.find((q) => q.sql.startsWith('UPDATE customers cu SET ownership_asked_at = now()'))!;
    expect(claim.params).toEqual([CUSTOMER, 't1', MAX_OWNERSHIP_QUESTIONS_PER_DAY]);
    expect(claim.sql).toContain('cu.agent_standing IS NULL AND cu.ownership_asked_at IS NULL');
    expect(claim.sql).toContain("q.ownership_asked_at > now() - interval '1 day'");

    const [tenantId, question] = t.telegram.askTenant.mock.calls[0];
    expect(tenantId).toBe('t1');
    expect(question.text).toBe(
      [
        '👤 Менеджер відповів контакту Олена @olena.cafe',
        'Цей чат завжди вестиме менеджер?',
        '',
        'Без відповіді AI-агент мовчатиме в цьому чаті 6 год після останнього повідомлення менеджера.',
        '',
        'https://platform.directmate.app/conversations/c1',
      ].join('\n'),
    );
    expect(question.buttons).toEqual([
      { text: 'Так, завжди менеджер', data: `own:y:${CUSTOMER}` },
      { text: 'Ні, AI-агент може відповідати', data: `own:n:${CUSTOMER}` },
    ]);
  });

  it("uses the store's own pause, in the pause and in the question", async () => {
    const t = setup();
    const config = { ...AGENCY, engagement: { ...AGENCY.engagement, managerPauseHours: 12 } };
    expect(await t.service.managerReplied(reply({ agencyConfig: config }))).toEqual({ pauseMs: 12 * HOUR, asked: true });
    expect(t.telegram.askTenant.mock.calls[0][1].text).toContain('мовчатиме в цьому чаті 12 год');
  });

  it('pauses 30 minutes in a chat the team said the agent may answer, and the store\'s hours for a muted contact; asks neither', async () => {
    const engaged = setup({ replied: { agent_standing: 'engage' } });
    expect(await engaged.service.managerReplied(reply())).toEqual({ pauseMs: 30 * 60 * 1000, asked: false });
    const muted = setup({ replied: { agent_standing: 'mute' } });
    expect(await muted.service.managerReplied(reply())).toEqual({ pauseMs: 6 * HOUR, asked: false });
    expect(engaged.telegram.askTenant).not.toHaveBeenCalled();
    expect(muted.telegram.askTenant).not.toHaveBeenCalled();
  });

  it('asks nothing while the store is paused, for a contact on the never-answer list, or an unknown contact', async () => {
    const paused = setup();
    expect(await paused.service.managerReplied(reply({ operatingMode: 'paused' }))).toEqual({ pauseMs: 6 * HOUR, asked: false });
    const listed = setup({ replied: { username: 'Olya_Team' } });
    expect(await listed.service.managerReplied(reply())).toEqual({ pauseMs: 6 * HOUR, asked: false });
    const unknown = setup({ replied: null });
    expect(await unknown.service.managerReplied(reply())).toEqual({ pauseMs: 6 * HOUR, asked: false });
    for (const t of [paused, listed, unknown]) {
      expect(t.telegram.askTenant).not.toHaveBeenCalled();
      expect(t.queries.some((q) => q.sql.includes('ownership_asked_at = now()'))).toBe(false);
    }
  });

  it('sends nothing when the claim fails (asked before, or the daily cap), and undoes a claim no chat got', async () => {
    const capped = setup({ ownClaim: false });
    expect(await capped.service.managerReplied(reply())).toEqual({ pauseMs: 6 * HOUR, asked: false });
    expect(capped.telegram.askTenant).not.toHaveBeenCalled();

    const noChat = setup({ sent: 0 });
    expect(await noChat.service.managerReplied(reply())).toEqual({ pauseMs: 6 * HOUR, asked: false });
    expect(noChat.queries.at(-1)!.sql).toBe('UPDATE customers SET ownership_asked_at = NULL WHERE id = $1 AND tenant_id = $2');
  });

  it("keeps the store's pause when anything fails", async () => {
    const t = setup();
    t.telegram.askTenant.mockRejectedValueOnce(new Error('Telegram down'));
    expect(await t.service.managerReplied(reply())).toEqual({ pauseMs: 6 * HOUR, asked: false });
  });

  it('registers its «own» prefix with Telegram', () => {
    const t = setup();
    t.service.onModuleInit();
    expect(t.telegram.onCallback).toHaveBeenCalledWith('own', expect.any(Function));
  });

  it('on «Так» mutes the contact as manager-owned, touches no conversation, and rewrites the question with the answer', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-19T12:40:00Z') });
    try {
      const t = setup();
      expect(await t.service.answerOwnershipTap(`own:y:${CUSTOMER}`, '111', { by: 'Вікторія', text: QUESTION })).toEqual({
        toast: 'Збережено: AI-агент не відповідатиме цьому контакту',
        text: [
          '👤 Менеджер відповів контакту Олена @olena.cafe',
          'Цей чат завжди вестиме менеджер?',
          '',
          'https://platform.directmate.app/conversations/c1',
          '',
          '🔇 Відповідь: «Так, завжди менеджер» (Вікторія, 14:40).',
          'AI-агент не відповідатиме цьому контакту. Повернути: Налаштування → Контакти → «Кому AI-агент не відповідає».',
        ].join('\n'),
      });
      expect(t.writes().map((w) => w.params)).toEqual([[CUSTOMER, 't1', 'mute', 'manager_owned']]);
      expect(t.queries.some((q) => q.sql.startsWith('UPDATE conversations'))).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('appends the answer as a line when Telegram sent no text, and names nobody when it gave no name', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-19T12:40:00Z') });
    try {
      const t = setup();
      expect(await t.service.answerOwnershipTap(`own:n:${CUSTOMER}`, '111', { by: null, text: null })).toBe(
        '✅ Відповідь: «Ні, AI-агент може відповідати» (14:40).\nПісля повідомлення менеджера AI-агент мовчить у цьому чаті 30 хвилин.',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('takes out only the line about the wait without an answer, wherever it is, and keeps a question without it whole', () => {
    expect(answeredOwnershipText(QUESTION, 'A')).toBe(
      ['👤 Менеджер відповів контакту Олена @olena.cafe', 'Цей чат завжди вестиме менеджер?', '', 'https://platform.directmate.app/conversations/c1', '', 'A'].join('\n'),
    );
    const noLink = QUESTION.split('\n').slice(0, 4).join('\n');
    expect(answeredOwnershipText(noLink, 'A')).toBe('👤 Менеджер відповів контакту Олена @olena.cafe\nЦей чат завжди вестиме менеджер?\n\nA');
    expect(answeredOwnershipText('Інший текст', 'A')).toBe('Інший текст\n\nA');
  });

  it('on «Ні» lets the agent answer, releases their latest Instagram conversation from the pause, and re-arms the reply', async () => {
    const t = setup();
    const outcome = await t.service.answerOwnershipTap(`own:n:${CUSTOMER}`, '111', { by: 'Вікторія', text: QUESTION });
    expect(t.writes().map((w) => w.params)).toEqual([[CUSTOMER, 't1', 'engage', 'manager_released']]);

    const release = t.queries.find((q) => q.sql.startsWith('UPDATE conversations c SET status'))!;
    expect(release.params).toEqual(['t1', CUSTOMER, 'active', 'human_in_control']);
    expect(release.sql).toContain('needs_handoff = false, auto_resume_at = NULL');
    expect(release.sql).toContain("channel = 'instagram'");
    const order = t.queries.map((q) => q.sql);
    expect(order.findIndex((s) => s.startsWith('UPDATE conversations c SET status'))).toBeLessThan(
      order.findIndex((s) => s.startsWith('UPDATE conversations c SET reply_due_at')),
    );
    expect(outcome).toEqual({ toast: 'Збережено: AI-агент може відповідати цьому контакту', text: expect.any(String) });
    const text = (outcome as { text: string }).text;
    expect(text).not.toContain('Без відповіді');
    expect(text).toMatch(
      /\n\n✅ Відповідь: «Ні, AI-агент може відповідати» \(Вікторія, \d\d:\d\d\)\.\nПісля повідомлення менеджера AI-агент мовчить у цьому чаті 30 хвилин\.$/,
    );
  });

  it("ignores a tap from a chat the contact's store didn't connect, an unknown contact and a stranger's button", async () => {
    const otherChat = setup({ chats: ['111'] });
    expect(await otherChat.service.answerOwnershipTap(`own:y:${CUSTOMER}`, '999', { by: 'Вікторія', text: QUESTION })).toBeNull();
    expect(otherChat.writes()).toHaveLength(0);

    const unknown = setup({ tapTenant: null });
    expect(await unknown.service.answerOwnershipTap(`own:n:${CUSTOMER}`, '111', { by: 'Вікторія', text: QUESTION })).toBeNull();
    expect(unknown.queries.some((q) => q.sql.startsWith('UPDATE'))).toBe(false);

    const garbage = setup();
    expect(await garbage.service.answerOwnershipTap('own:x:not-an-id', '111', { by: 'Вікторія', text: QUESTION })).toBeNull();
    expect(garbage.queries).toHaveLength(0);
  });
});

describe('EngagementService: the failure notice and the admin lists', () => {
  it('tells us once per store per 10 minutes: store, slug, reason and link, never what the contact wrote', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-04T10:00:00Z') });
    try {
      const t = setup();
      await t.service.noticeFailure({ tenantId: 't1', conversationId: 'c1', reason: 'agent_error' });
      await t.service.noticeFailure({ tenantId: 't1', conversationId: 'c2', reason: 'runner_error' });
      await t.service.noticeFailure({ tenantId: 't2', conversationId: 'c3', reason: 'agent_error' });
      expect(t.telegram.notifyPlatform).toHaveBeenCalledTimes(2);
      expect(t.telegram.notifyPlatform.mock.calls[0][0]).toBe(
        [
          '⚠️ AI-агент агенції промовчав через збій до своєї першої відповіді',
          '🏪 «Пробний кадр» (demo-agency)',
          'Причина: agent_error',
          'https://platform.directmate.app/conversations/c1',
        ].join('\n'),
      );
      jest.setSystemTime(new Date('2026-12-04T10:10:01Z'));
      await t.service.noticeFailure({ tenantId: 't1', conversationId: 'c4', reason: 'step_limit' });
      expect(t.telegram.notifyPlatform).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it("lists the store's contacts with a standing, the test chat left out, newest first, at most 200", async () => {
    const row = { id: CUSTOMER, username: null, full_name: 'Олена', standing: 'mute', reason: 'team_no', at: new Date('2026-12-04'), conversation_id: 'c1' };
    const t = setup({ contacts: [row] });
    expect(await t.service.contacts('t1')).toEqual([
      { id: CUSTOMER, username: null, fullName: 'Олена', standing: 'mute', reason: 'team_no', at: row.at, conversationId: 'c1' },
    ]);
    const [list] = t.queries;
    expect(list.params).toEqual(['t1', 200]);
    expect(list.sql).toContain("cu.tenant_id = $1 AND cu.agent_standing IS NOT NULL AND cu.channel <> 'test'");
    expect(list.sql).toContain('ORDER BY cu.agent_standing_at DESC');
  });

  it('undoes a standing inside the store, refuses the list\'s mute, and knows a contact of another store', async () => {
    const cleared = setup();
    expect(await cleared.service.clearStanding('t1', CUSTOMER)).toBe('cleared');
    const undo = cleared.queries.find((q) => q.sql.startsWith('UPDATE customers SET agent_standing = NULL'))!;
    expect(undo.params).toEqual([CUSTOMER, 't1']);
    expect(undo.sql).toContain("agent_standing_reason IS DISTINCT FROM 'never_answer_list'");

    expect(await setup({ cleared: false, existing: { reason: 'never_answer_list' } }).service.clearStanding('t1', CUSTOMER)).toBe('list');
    expect(await setup({ cleared: false, existing: null }).service.clearStanding('t2', CUSTOMER)).toBe('not_found');
  });
});
