import { MockLanguageModelV4 } from 'ai/test';
import { DEMO_AGENCY_CONFIG, DEMO_AGENCY_NOTES } from '../../../../scripts/seed/knowledge/demo-agency';
import { applyPatch, type BriefPatch, type LeadBriefView } from '../../../leads/lead-brief.service';
import type { AskCheck, TeamTurnState, TellCheck } from '../../../team-questions/team-questions.service';
import { AgentService } from '../../agent.service';
import type { AgentHistoryEntry } from '../../agent.types';
import { call, SETTINGS, text, USAGE } from '../../__fixtures__/shop-turn';
import type { AgentStoreSettings } from '../../store-settings.service';
import { AgentProfileRegistry } from '../profile-registry';
import type { ShopProfile } from '../shop.profile';
import type { ContactBackgroundView } from '../../../contact-backgrounds/background-kinds';
import { AGENCY_MANAGER_MARKER, AgencyProfile } from './agency.profile';
import { backgroundLines } from './agency-turn-context';

// The agency profile through the real AgentService with a scripted model: tools, guard, silence and the retry are
// the real code; the brief lives in memory.

const AGENCY: AgentStoreSettings = {
  ...SETTINGS,
  profile: 'agency',
  tenantName: 'Пробний кадр (demo)',
  knowledgeDoc: DEMO_AGENCY_NOTES,
  disallowedPhrases: [],
  agencyConfig: DEMO_AGENCY_CONFIG,
};

const EARLIER: LeadBriefView = {
  id: 'b0',
  conversationId: 'c0',
  kind: 'client',
  status: 'submitted',
  services: ['shoot_day'],
  answers: { niche: 'ресторан' },
  referral: false,
  contact: { telegram: '@restoran_demo_chef', phone: null, name: null, instagramOk: false },
  preferredCallTime: null,
  summary: 'Ресторан хоче зйомку за день.',
  detailsSent: [],
  submittedAt: new Date('2026-12-01T10:00:00Z'),
};

const NO_TEAM: TeamTurnState = { open: null, answers: [], contactFacts: [] };

function buildAgent(
  model: MockLanguageModelV4,
  opts: {
    settings?: AgentStoreSettings;
    earlier?: LeadBriefView | null;
    brief?: LeadBriefView | null;
    team?: Partial<TeamTurnState>;
    askCheck?: AskCheck;
    background?: ContactBackgroundView | null;
    /** What the AI-question check reads (3d): whether the contact raised being an AI. */
    aiRaised?: boolean;
  } = {},
) {
  let brief = opts.brief ?? null;
  const briefs = {
    current: jest.fn(async () => brief),
    earlierSubmitted: jest.fn(async () => opts.earlier ?? null),
    update: jest.fn(async (_scope: unknown, patch: BriefPatch) => {
      brief = applyPatch(brief ?? { ...EARLIER, id: 'b1', conversationId: 'c1', status: 'collecting', services: [], answers: {}, summary: null }, patch);
      return brief;
    }),
  };
  const team = {
    forTurn: jest.fn(async (): Promise<TeamTurnState> => ({ ...NO_TEAM, ...opts.team })),
    askCheck: jest.fn(async (): Promise<AskCheck> => opts.askCheck ?? { ok: true }),
    tellCheck: jest.fn(async (): Promise<TellCheck> => ({ ok: true })),
  };
  const backgrounds = { forContact: jest.fn(async () => opts.background ?? null) };
  const aiQuestion = { contactRaised: jest.fn(async (_history: unknown) => opts.aiRaised ?? true) };
  const config = { get: (key: string) => ({ 'agent.maxSteps': 6, 'agent.timeoutMs': 10_000 })[key] } as never;
  const agent = new AgentService(
    config,
    { resolve: () => ({ model, modelId: 'mock-model', provider: 'openai', source: 'env', providerOptions: {} }) } as never,
    { load: async () => opts.settings ?? AGENCY } as never,
    { load: async () => null } as never,
    { flaggedCategories: async () => [] } as never,
    new AgentProfileRegistry({ id: 'shop' } as unknown as ShopProfile, new AgencyProfile(briefs as never, team as never, backgrounds as never, aiQuestion as never)),
  );
  return { agent, briefs, team, backgrounds, aiQuestion };
}

const run = (
  agent: AgentService,
  history: AgentHistoryEntry[] = [{ role: 'customer', text: 'Скільки коштує ведення тікток?' }],
  extra: {
    canAskTeam?: boolean;
    teamFeedback?: { draft: string; feedback: string[] };
    earlierTeamFeedback?: string[];
    followUp?: { quietSince: Date };
  } = {},
) =>
  agent.runTurn({ tenantId: 't1', conversationId: 'c1', customerId: 'u1', history, now: new Date('2026-12-03T10:00:00Z'), ...extra });

describe('AgencyProfile through AgentService', () => {
  it('stays silent before any model call when the store has no valid agency config', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю!')] });
    const { agent } = buildAgent(model, { settings: { ...AGENCY, agencyConfig: { services: [] } } });
    const result = await run(agent);
    expect(result.silence?.reason).toBe('config_invalid');
    expect(result.silence?.detail).toContain('services');
    expect(result).toMatchObject({ reply: null, effects: [], handoff: null, attempts: [], steps: [] });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('stays silent before any model call when every service is a draft (no prices or summary)', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю!')] });
    const drafts = { ...DEMO_AGENCY_CONFIG, services: DEMO_AGENCY_CONFIG.services.map((s) => ({ ...s, prices: '' })) };
    const { agent } = buildAgent(model, { settings: { ...AGENCY, agencyConfig: drafts } });
    const result = await run(agent);
    expect(result.silence).toEqual({ reason: 'no_ready_services' });
    expect(result).toMatchObject({ reply: null, effects: [], handoff: null });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('leaves a draft service out of what the model sees', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю! Яка у вас ніша?')] });
    const services = DEMO_AGENCY_CONFIG.services.map((s) => (s.key === 'tiktok' ? { ...s, summary: '' } : s));
    const { agent } = buildAgent(model, { settings: { ...AGENCY, agencyConfig: { ...DEMO_AGENCY_CONFIG, services } } });
    await run(agent);
    const instructions = String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>)[0].content);
    expect(instructions).toContain('instagram · Ведення Instagram');
    expect(instructions).not.toContain('tiktok · Ведення TikTok');
    expect(instructions).not.toContain('Пакет «Ріст»');
  });

  it('ends the turn silent when the model calls stay_silent, with nothing sent or staged', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [call('stay_silent', { reason: 'team' }), text('не має бути')] });
    const { agent } = buildAgent(model);
    const result = await run(agent, [{ role: 'customer', text: 'Оль, завтра зйомка о 10?' }]);
    expect(result.silence).toEqual({ reason: 'team' });
    expect(result).toMatchObject({ reply: null, effects: [], handoff: null });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('lets a handoff beat silence when both are called', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [
            { type: 'tool-call' as const, toolCallId: 's', toolName: 'stay_silent', input: JSON.stringify({ reason: 'personal' }) },
            {
              type: 'tool-call' as const,
              toolCallId: 'h',
              toolName: 'handoff',
              input: JSON.stringify({ reason: 'needs_person', summaryForManager: 'Хоче договір' }),
            },
          ],
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage: USAGE,
          warnings: [],
        },
      ],
    });
    const { agent } = buildAgent(model);
    const result = await run(agent, [{ role: 'customer', text: 'Надішліть договір на підпис' }]);
    expect(result.silence).toBeUndefined();
    expect(result.handoff).toEqual({ reason: 'needs_person', summaryForManager: 'Хоче договір' });
  });

  it("retries an invented price with the agency's correction, and sends the corrected reply", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [text('Ведення TikTok коштує 15 000 грн.'), text('Ведення TikTok — від 18 000 грн на місяць. Яка у вас ніша?')],
    });
    const { agent } = buildAgent(model);
    const result = await run(agent);
    expect(result.attempts.map((a) => a.grounding.map((g) => g.kind))).toEqual([['price'], []]);
    expect(result.reply).toBe('Ведення TikTok — від 18 000 грн на місяць. Яка у вас ніша?');
    const retry = JSON.stringify(model.doGenerateCalls[1].prompt);
    expect(retry).toContain('Your reply was not sent');
    expect(retry).toContain("isn't in the services sheet");
  });

  it("gives the model the agency's prompt, tools, manager marker and turn context", async () => {
    const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю! Підкажіть, будь ласка, яка у вас ніша?')] });
    const { agent } = buildAgent(model, { earlier: EARLIER });
    await run(agent, [
      { role: 'manager', text: 'Добрий день, зараз підкажемо.' },
      { role: 'customer', text: 'Хочу ще раз про зйомку' },
    ]);
    const request = model.doGenerateCalls[0];
    const prompt = request.prompt as Array<{ role: string; content: unknown }>;
    expect(String(prompt[0].content)).toContain('You are the AI assistant of «Пробний кадр (demo)»');
    expect((request.tools ?? []).map((t) => t.name)).toEqual([
      'update_brief',
      'send_service_details',
      'submit_lead',
      'ask_team',
      'tell_team',
      'stay_silent',
      'handoff',
    ]);
    expect(prompt.some((m) => m.role === 'system' && m.content === AGENCY_MANAGER_MARKER)).toBe(true);
    const context = String(prompt[prompt.length - 1].content);
    expect(context).toContain("- Agency's local time:");
    expect(context).toContain('- Brief: nothing saved yet.');
    expect(context).toContain('Their earlier request went to the team on');
    expect(context).toContain('(Клієнт; Зйомка за один день): Ресторан хоче зйомку за день.');
  });

  describe('asking the team (stage 3c)', () => {
    const LINKEDIN = [{ role: 'customer' as const, text: 'Скільки коштує ведення LinkedIn?' }];

    it('stages the question when the runner lets it ask, and sends nothing: the silent check (3f)', async () => {
      const model = new MockLanguageModelV4({
        doGenerate: [
          call('ask_team', { about: 'agency', question: 'Чи ведемо ми LinkedIn і яка ціна?' }),
          text('Уточню в команди й повернуся з відповіддю. А чим займається ваш бізнес?'),
        ],
      });
      const { agent, team } = buildAgent(model);
      const result = await run(agent, LINKEDIN, { canAskTeam: true });
      expect(result.effects).toEqual([{ type: 'ask_team', about: 'agency', question: 'Чи ведемо ми LinkedIn і яка ціна?' }]);
      // Whatever the model wrote, nothing goes out until the team answers; the text stays in the attempt, unchecked.
      expect(result.reply).toBeNull();
      expect(result.handoff).toBeNull();
      expect(result.waiting).toEqual({ reason: 'waiting_for_team' });
      expect(result.silence).toBeUndefined();
      expect(result.attempts).toEqual([{ text: expect.stringContaining('Уточню в команди'), grounding: [], style: [] }]);
      expect(team.askCheck).toHaveBeenCalledWith({ tenantId: 't1', conversationId: 'c1', customerId: 'u1' });
    });

    it('an empty reply after the question is no failure: the turn waits for the team (3f)', async () => {
      const model = new MockLanguageModelV4({
        doGenerate: [
          call('ask_team', { about: 'agency', question: 'Чи ведемо ми LinkedIn?' }),
          text(''),
        ],
      });
      const { agent } = buildAgent(model);
      const result = await run(agent, LINKEDIN, { canAskTeam: true });
      // An empty reply is no failure here: the turn waits for the team.
      expect(result.waiting).toEqual({ reason: 'waiting_for_team' });
      expect(result.handoff).toBeNull();
      expect(result.effects.map((e) => e.type)).toEqual(['ask_team']);
    });

    it('a handoff in the same turn beats the wait (3f)', async () => {
      const model = new MockLanguageModelV4({
        doGenerate: [
          call('ask_team', { about: 'contact', question: 'Чи обіцяли їй знижку?' }),
          call('handoff', { reason: 'customer_asked_for_human', summaryForManager: 'Просить людину.' }),
          text('Звісно, передаю.'),
        ],
      });
      const { agent } = buildAgent(model);
      const result = await run(agent, LINKEDIN, { canAskTeam: true });
      expect(result.waiting).toBeUndefined();
      expect(result.handoff?.reason).toBe('customer_asked_for_human');
    });

    it("refuses when the runner doesn't let it ask, and retries a «уточню в команди» nothing backs", async () => {
      const model = new MockLanguageModelV4({
        doGenerate: [
          call('ask_team', { about: 'agency', question: 'Чи ведемо ми LinkedIn?' }),
          text('Уточню в команди й повернуся.'),
          text('Точну ціну назве команда: можу передати ваш запит.'),
        ],
      });
      const { agent, team } = buildAgent(model);
      const result = await run(agent, LINKEDIN, { canAskTeam: false });
      expect(result.effects).toEqual([]);
      expect(team.askCheck).not.toHaveBeenCalled();
      expect(result.attempts.map((a) => a.grounding.map((g) => g.kind))).toEqual([['team'], []]);
      // Calls: the tool call, the first reply, then the retry with the correction.
      expect(JSON.stringify(model.doGenerateCalls[2].prompt)).toContain('ask_team was not called');
      expect(String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>).at(-1)?.content)).toContain("You can't ask the team now");
    });

    it("reads the team's store-wide answers in the notes, this contact's facts and the open question in the turn context", async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text('LinkedIn ведемо: від 14 000 грн на місяць. Яка у вас ніша?')] });
      const { agent } = buildAgent(model, {
        settings: { ...AGENCY, knowledgeDoc: `${AGENCY.knowledgeDoc}\n\n# Відповіді команди\n- №7 · Ведення LinkedIn — від 14 000 грн на місяць.` },
        team: {
          contactFacts: [{ text: 'Монтаж для цього клієнта буде готовий завтра до 18:00.', keptAt: new Date('2026-12-03T12:00:00Z') }],
          open: { number: 4, about: 'contact', question: 'Чи обіцяли їй безкоштовні відео?' },
        },
      });
      const result = await run(agent, LINKEDIN, { canAskTeam: true });
      // The team's line in the notes backs the price.
      expect(result.attempts.map((a) => a.grounding)).toEqual([[]]);
      const prompt = model.doGenerateCalls[0].prompt as Array<{ role: string; content: unknown }>;
      const system = String(prompt[0].content);
      expect(system).not.toContain('## What the team told you');
      expect(system).toContain('- №7 · Ведення LinkedIn — від 14 000 грн на місяць.');
      const context = String(prompt.at(-1)?.content);
      // The day the team said it: «завтра» counts from then, not from today.
      expect(context).toContain(
        'What the team told you about this contact: «Монтаж для цього клієнта буде готовий завтра до 18:00.» (said on 3 грудня).',
      );
      expect(context).toContain('counts from the day it was said, not from today');
      expect(context).toContain("You asked the team (about this contact): «Чи обіцяли їй безкоштовні відео?». No answer yet: don't ask again");
      // The team's number stays theirs: the contact never needs it.
      expect(context).not.toContain('№4');
    });

    it("passes the team's answer on: its price counts, and «уточнила в команди» is backed", async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text('Уточнила в команди: LinkedIn ведемо, від 14 000 грн на місяць.')] });
      const { agent } = buildAgent(model, {
        team: { answers: [{ id: 'q3', number: 3, question: 'Чи ведемо LinkedIn?', answer: 'Так, від 14 000 грн на місяць.' }] },
      });
      const result = await run(agent, [...LINKEDIN, { role: 'bot', text: 'Уточню в команди й повернуся.' }], { canAskTeam: true });
      expect(result.attempts.map((a) => a.grounding)).toEqual([[]]);
      expect(result.reply).toBe('Уточнила в команди: LinkedIn ведемо, від 14 000 грн на місяць.');
      const context = String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>).at(-1)?.content);
      expect(context).toContain('The team answered your question «Чи ведемо LinkedIn?»: «Так, від 14 000 грн на місяць.»');
    });
  });

  describe('a reply that brings up being an AI, when the store asked not to (3d)', () => {
    const QUIET: AgentStoreSettings = { ...AGENCY, agencyConfig: { ...DEMO_AGENCY_CONFIG, style: { announceAi: false } } };
    const AI_REPLY = 'Вітаю! Я AI-асистент агенції. Ведення TikTok від 18 000 грн на місяць.';
    const PLAIN = 'Вітаємо! Ведення TikTok від 18 000 грн на місяць. Для якого бізнесу?';

    it('asks the small model whether the contact raised it, once a turn, and rewrites the reply when they did not', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text(AI_REPLY), text(AI_REPLY)] });
      const { agent, aiQuestion } = buildAgent(model, { settings: QUIET, aiRaised: false });
      const result = await run(agent);
      expect(result.attempts.map((a) => a.style.map((v) => v.rule))).toEqual([['ai_unprompted'], ['ai_unprompted']]);
      // Style: regenerated once, then sent.
      expect(result.reply).toBe(AI_REPLY);
      expect(aiQuestion.contactRaised).toHaveBeenCalledTimes(1);
    });

    it('lets the mention pass when the contact asked, however they put it', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text(AI_REPLY)] });
      const { agent, aiQuestion } = buildAgent(model, { settings: QUIET, aiRaised: true });
      const result = await run(agent, [{ role: 'customer', text: 'А з ким я переписуюсь, з живою людиною?' }]);
      expect(result.attempts.map((a) => a.style)).toEqual([[]]);
      expect(result.reply).toBe(AI_REPLY);
      expect(aiQuestion.contactRaised).toHaveBeenCalledWith([{ role: 'customer', text: 'А з ким я переписуюсь, з живою людиною?' }]);
    });

    it('makes no call for a reply without an AI word, or for a store that announces the agent', async () => {
      const plain = buildAgent(new MockLanguageModelV4({ doGenerate: [text(PLAIN)] }), { settings: QUIET, aiRaised: false });
      expect((await run(plain.agent)).reply).toBe(PLAIN);
      expect(plain.aiQuestion.contactRaised).not.toHaveBeenCalled();
      const announcing = buildAgent(new MockLanguageModelV4({ doGenerate: [text(AI_REPLY)] }), { aiRaised: false });
      expect((await run(announcing.agent)).attempts.map((a) => a.style)).toEqual([[]]);
      expect(announcing.aiQuestion.contactRaised).not.toHaveBeenCalled();
    });
  });

  describe("the team's feedback on a drafted reply (hybrid mode, stage 6)", () => {
    const DRAFT = 'Вітаю! Ведення TikTok від 18 000 грн на місяць.';
    const REWORKED = 'Вітаю! Для вас ведення TikTok буде 12 300 грн на місяць.';

    it("gives the agent its draft and the team's words, and takes a price the team names as the team's", async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text(REWORKED)] });
      const { agent } = buildAgent(model);
      const result = await run(agent, undefined, { teamFeedback: { draft: DRAFT, feedback: ['для них зробимо за 12 300 грн, так і напиши'] } });
      expect(result.attempts.map((a) => a.grounding)).toEqual([[]]);
      expect(result.reply).toBe(REWORKED);
      const context = String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>).at(-1)?.content);
      expect(context).toContain(`It was NOT sent: the contact hasn't seen it. Your draft: «${DRAFT}».`);
      expect(context).toContain("- The team's feedback: «для них зробимо за 12 300 грн, так і напиши». Write the reply again as «When the team reviews your reply» says.");
      // The feedback is the last thing in the context: the freshest word the agent reads.
      expect(context.trimEnd().endsWith('says.')).toBe(true);
    });

    it('still refuses that price when nobody on the team named it', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text(REWORKED), text('Вітаю! Ведення TikTok від 18 000 грн на місяць.')] });
      const { agent } = buildAgent(model);
      const result = await run(agent, undefined, { teamFeedback: { draft: DRAFT, feedback: ['коротше'] } });
      expect(result.attempts[0].grounding.map((v) => v.kind)).toEqual(['price']);
      expect(result.reply).toBe('Вітаю! Ведення TikTok від 18 000 грн на місяць.');
    });

    it('numbers several rounds of feedback, oldest first, each on one line', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю! Розкажіть про ваш бізнес.')] });
      const { agent } = buildAgent(model);
      await run(agent, undefined, { teamFeedback: { draft: 'Перша\nчернетка', feedback: ['без ціни', 'і коротше,\nбудь ласка'] } });
      const context = String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>).at(-1)?.content);
      expect(context).toContain('Your draft: «Перша чернетка».');
      expect(context).toContain("The team's feedback, oldest first (the last one is about your latest draft): 1) «без ціни» 2) «і коротше, будь ласка».");
    });

    it("keeps what the team said about earlier drafts for later replies, its facts the team's word", async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text(REWORKED)] });
      const { agent } = buildAgent(model);
      const result = await run(agent, undefined, { earlierTeamFeedback: ['без питань про бюджет', 'для них\nзробимо за 12 300 грн'] });
      expect(result.attempts.map((a) => a.grounding)).toEqual([[]]);
      const context = String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>).at(-1)?.content);
      expect(context).toContain(
        '- What the team said about your earlier drafts in this conversation, oldest first: 1) «без питань про бюджет» ' +
          '2) «для них зробимо за 12 300 грн». It still holds for this reply, as «When the team reviews your reply» says.',
      );
      // No draft is being reworked.
      expect(context).not.toContain('It was NOT sent');
      const prompt = String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>)[0].content);
      expect(prompt).toContain("save its key in update_brief's skip");
    });

    it('carries the rules for a review in the prompt, and nothing about one in an ordinary turn', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю!')] });
      const { agent } = buildAgent(model);
      await run(agent);
      const prompt = model.doGenerateCalls[0].prompt as Array<{ role: string; content: unknown }>;
      expect(String(prompt[0].content)).toContain('## When the team reviews your reply');
      expect(String(prompt.at(-1)?.content)).not.toContain("The team's feedback");
    });
  });

  describe('a reminder to a quiet lead (stage 7)', () => {
    const QUIET = [
      { role: 'customer' as const, text: 'Скільки коштує ведення тікток?' },
      { role: 'bot' as const, text: 'Від 18 000 грн на місяць. Для якої ніші плануєте ролики?' },
    ];

    it('tells the agent the turn is a reminder, since when the contact is quiet, and where its rules are', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text('Підкажіть, будь ласка, для якої ніші плануєте ролики?')] });
      const { agent } = buildAgent(model);
      // 10:00 UTC is 12:00 in Kyiv; the agent asked at 06:00 UTC, four hours before.
      await run(agent, QUIET, { followUp: { quietSince: new Date('2026-12-03T06:00:00Z') } });
      const context = String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>).at(-1)?.content);
      expect(context).toContain("- This turn is a reminder. The contact hasn't answered your last message (");
      expect(context).toContain('08:00');
      expect(context).toContain('about 4 h ago) and wrote nothing new. Follow «Reminding a quiet contact»');
      expect(context).toContain('or stay_silent with reason no_reminder.');
    });

    it('carries the rules for a reminder and for a contact already in touch elsewhere, and no reminder line otherwise', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю!')] });
      const { agent } = buildAgent(model);
      await run(agent);
      const prompt = model.doGenerateCalls[0].prompt as Array<{ role: string; content: unknown }>;
      expect(String(prompt[0].content)).toContain('## Reminding a quiet contact');
      expect(String(prompt[0].content)).toContain('Call stay_silent (no_reminder)');
      expect(String(prompt[0].content)).toContain("They say they're already in touch with the team elsewhere");
      expect(String(prompt.at(-1)?.content)).not.toContain('This turn is a reminder');
    });

    it('lets the agent send no reminder', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [call('stay_silent', { reason: 'no_reminder' })] });
      const { agent } = buildAgent(model);
      const result = await run(agent, QUIET, { followUp: { quietSince: new Date('2026-12-03T06:00:00Z') } });
      expect(result.silence).toEqual({ reason: 'no_reminder' });
      expect(result.reply).toBeNull();
    });
  });

  describe('what happened before the agent joined (stage 5a)', () => {
    const BACKGROUND: ContactBackgroundView = {
      id: 'bg-1',
      externalUserId: 'igsid-1',
      username: null,
      kind: 'client',
      stage: 'offer_made',
      waitingOn: 'contact',
      lastFrom: 'agency',
      summary: 'Кавʼярня, хочуть TikTok з нуля. Менеджер назвав 15 000 грн на місяць.',
      agreed: ['15 000 грн на місяць за TikTok, якщо почнуть до кінця місяця'],
      open: ['Чи потрібна зйомка'],
      lastMessageAt: new Date('2026-11-14T10:00:00Z'),
      readAt: new Date('2026-12-02T10:00:00Z'),
      source: 'batch',
      messagesRead: 30,
    };

    it("gives the agent the contact's earlier conversation, dated, as background", async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text('Раді, що ви повернулися! Коли вам зручно зідзвонитися?')] });
      const { agent, backgrounds } = buildAgent(model, { background: BACKGROUND });
      await run(agent, [{ role: 'customer', text: 'Добрий день, ми готові' }]);
      expect(backgrounds.forContact).toHaveBeenCalledWith('t1', 'u1');
      const context = String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>).at(-1)?.content);
      expect(context).toContain(
        "- Before you joined (see «Before you joined»): this contact's earlier Instagram conversation with the agency " +
          '(read on 2 грудня 2026 р.; their last message then was on 14 листопада 2026 р.). They looked like a prospective client.',
      );
      expect(context).toContain('Where it stood: the agency had named a price or sent what a service includes.');
      expect(context).toContain('Summary: «Кавʼярня, хочуть TikTok з нуля. Менеджер назвав 15 000 грн на місяць.»');
      expect(context).toContain('Said or settled then: «15 000 грн на місяць за TikTok, якщо почнуть до кінця місяця».');
      expect(context).toContain('Left open: «Чи потрібна зйомка».');
    });

    it("a price from the summary is no source: the guard still asks for the sheet's or the team's", async () => {
      const model = new MockLanguageModelV4({
        doGenerate: [text('Так, 15 000 грн на місяць, як домовлялись.'), text('Уточнимо деталі на дзвінку. Коли вам зручно?')],
      });
      const { agent } = buildAgent(model, { background: BACKGROUND });
      const result = await run(agent, [{ role: 'customer', text: 'Добрий день, ми готові починати' }]);
      expect(result.attempts[0].grounding.map((v) => v.kind)).toContain('price');
      expect(result.reply).toBe('Уточнимо деталі на дзвінку. Коли вам зручно?');
    });

    it('no background, no line', async () => {
      const model = new MockLanguageModelV4({ doGenerate: [text('Вітаю! Розкажіть про ваш бізнес.')] });
      const { agent } = buildAgent(model);
      await run(agent);
      expect(String((model.doGenerateCalls[0].prompt as Array<{ content: unknown }>).at(-1)?.content)).not.toContain('Before you joined');
    });

    it('a label-only background says who they looked like and nothing more', () => {
      const lines = backgroundLines({ ...BACKGROUND, kind: 'team', stage: null, summary: null, agreed: [], open: [] }, 'Europe/Kyiv');
      expect(lines).toEqual([
        "- Before you joined: this contact's earlier Instagram conversation with the agency (read on 2 грудня 2026 р.; " +
          "their last message then was on 14 листопада 2026 р.) looked like the agency's own team, an actor or a contractor " +
          'talking about work; nothing more was kept.',
      ]);
    });
  });

  describe('current clients (stage 3e)', () => {
    const APPROVAL = [
      { role: 'manager' as const, text: 'Ось чорновий монтаж трьох рілсів, гляньте, будь ласка.' },
      { role: 'customer' as const, text: 'Все супер, публікуйте 👍' },
    ];

    it('stages the message for the team, and «передали команді» then passes the guard', async () => {
      const model = new MockLanguageModelV4({
        doGenerate: [
          call('tell_team', { note: 'Клієнт погодив чорновий монтаж трьох рілсів: можна публікувати.' }),
          text('Дякуємо! Передали команді 🙌'),
        ],
      });
      const { agent, team } = buildAgent(model);
      const result = await run(agent, APPROVAL, { canAskTeam: true });
      expect(result.effects).toEqual([{ type: 'tell_team', note: 'Клієнт погодив чорновий монтаж трьох рілсів: можна публікувати.' }]);
      expect(result.attempts.map((a) => a.grounding)).toEqual([[]]);
      expect(result.reply).toBe('Дякуємо! Передали команді 🙌');
      expect(team.tellCheck).toHaveBeenCalledWith({ tenantId: 't1', conversationId: 'c1', customerId: 'u1' });
    });

    it('retries «передали команді» that nothing passed on, naming tell_team in the correction', async () => {
      const model = new MockLanguageModelV4({
        doGenerate: [
          text('Дякуємо! Передали команді 🙌'),
          call('tell_team', { note: 'Клієнт погодив монтаж: можна публікувати.' }),
          text('Дякуємо! Передали команді 🙌'),
        ],
      });
      const { agent } = buildAgent(model);
      const result = await run(agent, APPROVAL, { canAskTeam: true });
      expect(result.attempts.map((a) => a.grounding.map((g) => g.kind))).toEqual([['told'], []]);
      expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('call tell_team with a short note');
      expect(result.effects).toEqual([{ type: 'tell_team', note: 'Клієнт погодив монтаж: можна публікувати.' }]);
    });

    it('hands a complaint off with nothing to say: the handoff stands, whatever the model writes after it', async () => {
      const model = new MockLanguageModelV4({
        doGenerate: [call('handoff', { reason: 'complaint', summaryForManager: 'Незадоволена зірваними термінами.' }), text('')],
      });
      const { agent } = buildAgent(model);
      const result = await run(agent, [{ role: 'customer', text: 'Ви вже вдруге зриваєте терміни, це неприпустимо!' }]);
      expect(result.handoff).toEqual({ reason: 'complaint', summaryForManager: 'Незадоволена зірваними термінами.' });
      expect(result.reply).toBeNull();
      // The tool's own answer told the model to write nothing.
      expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('Write nothing');
    });
  });

  it('stages the «що входить» text for the runner, and a brief written this turn backs «записала»', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        call('update_brief', { kind: 'client', services: ['tiktok'] }, 'u1'),
        call('send_service_details', { service: 'tiktok' }, 's1'),
        text('Записала. Ось що входить у ведення TikTok:'),
      ],
    });
    const { agent } = buildAgent(model);
    const result = await run(agent, [{ role: 'customer', text: 'Що входить у ведення тіктоку?' }]);
    expect(result.reply).toBe('Записала. Ось що входить у ведення TikTok:');
    expect(result.effects).toEqual([
      { type: 'send_text', purpose: 'service_details', key: 'tiktok', text: expect.stringContaining('Аналіз ніші й конкурентів') },
    ]);
  });
});
