import { MockLanguageModelV4 } from 'ai/test';
import { DEMO_AGENCY_CONFIG, DEMO_AGENCY_NOTES } from '../../../../scripts/seed/knowledge/demo-agency';
import { applyPatch, type BriefPatch, type LeadBriefView } from '../../../leads/lead-brief.service';
import { AgentService } from '../../agent.service';
import type { AgentHistoryEntry } from '../../agent.types';
import { call, SETTINGS, text, USAGE } from '../../__fixtures__/shop-turn';
import type { AgentStoreSettings } from '../../store-settings.service';
import { AgentProfileRegistry } from '../profile-registry';
import type { ShopProfile } from '../shop.profile';
import { AGENCY_MANAGER_MARKER, AgencyProfile } from './agency.profile';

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

function buildAgent(
  model: MockLanguageModelV4,
  opts: { settings?: AgentStoreSettings; earlier?: LeadBriefView | null; brief?: LeadBriefView | null } = {},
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
  const config = { get: (key: string) => ({ 'agent.maxSteps': 6, 'agent.timeoutMs': 10_000 })[key] } as never;
  const agent = new AgentService(
    config,
    { resolve: () => ({ model, modelId: 'mock-model', provider: 'openai', source: 'env', providerOptions: {} }) } as never,
    { load: async () => opts.settings ?? AGENCY } as never,
    { load: async () => null } as never,
    { flaggedCategories: async () => [] } as never,
    new AgentProfileRegistry({ id: 'shop' } as unknown as ShopProfile, new AgencyProfile(briefs as never)),
  );
  return { agent, briefs };
}

const run = (agent: AgentService, history: AgentHistoryEntry[] = [{ role: 'customer', text: 'Скільки коштує ведення тікток?' }]) =>
  agent.runTurn({ tenantId: 't1', conversationId: 'c1', customerId: 'u1', history, now: new Date('2026-12-03T10:00:00Z') });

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
    expect(String(prompt[0].content)).toContain('You are the first-line manager of «Пробний кадр (demo)»');
    expect((request.tools ?? []).map((t) => t.name)).toEqual(['update_brief', 'send_service_details', 'submit_lead', 'stay_silent', 'handoff']);
    expect(prompt.some((m) => m.role === 'system' && m.content === AGENCY_MANAGER_MARKER)).toBe(true);
    const context = String(prompt[prompt.length - 1].content);
    expect(context).toContain("- Agency's local time:");
    expect(context).toContain('- Brief: nothing saved yet.');
    expect(context).toContain('Their earlier request went to the team on');
    expect(context).toContain('(Клієнт; Зйомка за один день): Ресторан хоче зйомку за день.');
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
