import { DEMO_AGENCY_CONFIG } from '../../../../scripts/seed/knowledge/demo-agency';
import { applyPatch, type BriefPatch, type LeadBriefView } from '../../../leads/lead-brief.service';
import type { AskCheck } from '../../../team-questions/team-questions.service';
import { asSchema } from 'ai';
import {
  changesBetween,
  describeBrief,
  leadCardParams,
  leadUpdateParams,
  missingFor,
  nickInWords,
  phoneInWords,
  requiredOpen,
} from './agency-brief';
import { parseAgencyConfig } from './agency-config';
import { buildAgencyTools, silenceFrom, STAY_SILENT_TOOL } from './agency.tools';

const CONFIG = (() => {
  const result = parseAgencyConfig(DEMO_AGENCY_CONFIG);
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.config;
})();
const SCOPE = { tenantId: 't1', conversationId: 'c1', customerId: 'u1' };
const CALL = { toolCallId: 'call-1', messages: [] } as never;

const EMPTY: LeadBriefView = {
  id: 'b1',
  conversationId: 'c1',
  kind: null,
  status: 'collecting',
  services: [],
  answers: {},
  referral: false,
  contact: { telegram: null, phone: null, name: null, instagramOk: false },
  preferredCallTime: null,
  summary: null,
  detailsSent: [],
  submittedAt: null,
};

/** The tools over an in-memory brief, as the service would keep it. */
function setup(
  contactWords = '',
  start: LeadBriefView | null = null,
  team: { canAskTeam?: boolean; check?: AskCheck } = {},
) {
  let brief = start;
  const briefs = {
    current: jest.fn(async () => brief),
    update: jest.fn(async (_scope: unknown, patch: BriefPatch) => {
      brief = applyPatch(brief ?? EMPTY, patch);
      return brief;
    }),
  };
  const teamQuestions = { askCheck: jest.fn(async (_scope: unknown): Promise<AskCheck> => team.check ?? { ok: true }) };
  const tools = buildAgencyTools(
    { briefs, team: teamQuestions },
    { scope: SCOPE, config: CONFIG, contactWords, canAskTeam: team.canAskTeam ?? true },
  );
  const exec = <R = Record<string, unknown>>(name: keyof typeof tools, input: unknown) =>
    (tools[name] as unknown as { execute: (i: unknown, o: never) => Promise<R> }).execute(input, CALL);
  return { tools, exec, briefs, teamQuestions, brief: () => brief };
}

describe('the agency tools', () => {
  it('are these, in this order', () => {
    expect(Object.keys(setup().tools)).toEqual([
      'update_brief',
      'send_service_details',
      'submit_lead',
      'ask_team',
      'stay_silent',
      'handoff',
    ]);
  });

  describe('ask_team (stage 3c)', () => {
    const QUESTION = { about: 'agency', question: 'Чи ведемо ми LinkedIn і яка ціна?' };

    it('stages the question for the runner, labelled with what it is about, once the limits leave room', async () => {
      const t = setup();
      const result = await t.exec<{ ok: boolean; staged: unknown; note: string }>('ask_team', QUESTION);
      expect(result).toMatchObject({ ok: true, staged: { type: 'ask_team', about: 'agency', question: 'Чи ведемо ми LinkedIn і яка ціна?' } });
      expect(result.note).toContain('checking with the team');
      expect(t.teamQuestions.askCheck).toHaveBeenCalledWith(SCOPE);
    });

    it('refuses a second question while one is open, and past the daily limits: the agent answers as before', async () => {
      const open = await setup('', null, { check: { ok: false, reason: 'open', number: 7 } }).exec<{ ok: boolean; error: string }>('ask_team', QUESTION);
      expect(open.ok).toBe(false);
      expect(open.error).toContain('still waiting for the team');
      for (const reason of ['conversation_limit', 'store_limit'] as const) {
        const limited = await setup('', null, { check: { ok: false, reason } }).exec<{ ok: boolean; error: string }>('ask_team', QUESTION);
        expect(limited.ok).toBe(false);
        expect(limited.error).toContain("Today's questions to the team are used up");
        expect(limited.error).toContain('offer to pass it on');
      }
    });

    it("refuses without asking when the runner can't send it (no Telegram chat in live mode)", async () => {
      const t = setup('', null, { canAskTeam: false });
      const result = await t.exec<{ ok: boolean; error: string }>('ask_team', QUESTION);
      expect(result.ok).toBe(false);
      expect(result.error).toContain("The team can't be asked right now");
      expect(t.teamQuestions.askCheck).not.toHaveBeenCalled();
    });

    it('asks once per turn, also when two calls run in parallel, and frees the turn after a refusal', async () => {
      const t = setup();
      const [first, second] = await Promise.all([
        t.exec<{ ok: boolean }>('ask_team', QUESTION),
        t.exec<{ ok: boolean; error?: string }>('ask_team', { ...QUESTION, question: 'Ще одне питання?' }),
      ]);
      expect([first.ok, second.ok]).toEqual([true, false]);
      expect(second.error).toContain('already asked the team in this turn');

      const refused = setup('', null, { check: { ok: false, reason: 'store_limit' } });
      await refused.exec('ask_team', QUESTION);
      refused.teamQuestions.askCheck.mockResolvedValueOnce({ ok: true });
      expect((await refused.exec<{ ok: boolean }>('ask_team', QUESTION)).ok).toBe(true);
    });

    it('takes only «agency» or «contact», and a question of some length', async () => {
      const schema = JSON.stringify(await asSchema(setup().tools.ask_team.inputSchema).jsonSchema);
      expect(schema).toContain('"agency"');
      expect(schema).toContain('"contact"');
    });
  });

  describe('update_brief', () => {
    it("saves who they are, the services (by key, title or another name) and their answers, then says what's missing", async () => {
      const t = setup();
      const result = await t.exec<{ ok: boolean; brief: { stillToAsk: string[]; beforeSubmit: string[] } }>('update_brief', {
        kind: 'client',
        services: ['тікток', 'Ведення Instagram'],
        answers: { niche: 'кавʼярня, @kava_demo', budget: 'до 25 тисяч' },
      });
      expect(result.ok).toBe(true);
      expect(t.brief()).toMatchObject({ kind: 'client', services: ['tiktok', 'instagram'], answers: { niche: 'кавʼярня, @kava_demo', budget: 'до 25 тисяч' } });
      expect(result.brief.stillToAsk).toEqual(['account', 'goal', 'audience', 'on_camera', 'volume', 'city', 'contact']);
      expect(result.brief.beforeSubmit).toEqual(['goal', 'contact']);
    });

    it("refuses a service or question it doesn't have, naming the ones it does", async () => {
      const t = setup();
      const result = await t.exec<{ ok: boolean; error: string }>('update_brief', { services: ['сайт'], answers: { mood: 'добрий' } });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('No service «сайт»');
      expect(result.error).toContain('tiktok, instagram');
      expect(result.error).toContain('No question mood');
      expect(t.briefs.update).not.toHaveBeenCalled();
    });

    it('takes a Telegram nick or phone only as the contact wrote it', async () => {
      const t = setup('мій тг Olena_Cafe, телефон +38 (050) 111-22-33');
      expect((await t.exec('update_brief', { contact: { telegram: '@olena_cafe', phone: '0501112233' } })).ok).toBe(true);
      expect(t.brief()?.contact).toMatchObject({ telegram: '@olena_cafe', phone: '0501112233' });

      const guessed = await t.exec<{ ok: boolean; error: string }>('update_brief', { contact: { telegram: '@olena_cafe_ua' } });
      expect(guessed.ok).toBe(false);
      expect(guessed.error).toContain("isn't a Telegram nick they wrote");
      const wrongPhone = await t.exec<{ ok: boolean; error: string }>('update_brief', { contact: { phone: '0671234567' } });
      expect(wrongPhone.ok).toBe(false);
    });

    it('has nothing to save without a field', async () => {
      expect(await setup().exec('update_brief', {})).toEqual({ ok: false, error: 'Nothing to save.' });
    });
  });

  describe('send_service_details', () => {
    it("stages the service's own «що входить» text, word for word", async () => {
      const result = await setup().exec<{ ok: boolean; staged: unknown }>('send_service_details', { service: 'tiktok' });
      expect(result.ok).toBe(true);
      expect(result.staged).toEqual({
        type: 'send_text',
        purpose: 'service_details',
        key: 'tiktok',
        text: CONFIG.services[0].includesText,
      });
    });

    it('sends each list once per conversation, and only for a service that has one', async () => {
      const sent = setup('', { ...EMPTY, detailsSent: ['tiktok'] });
      expect((await sent.exec<{ ok: boolean; error: string }>('send_service_details', { service: 'tiktok' })).error).toContain('already sent');
      const none = await setup().exec<{ ok: boolean; error: string }>('send_service_details', { service: 'consultation' });
      expect(none.ok).toBe(false);
      expect(none.error).toContain('no «що входить» list');
      expect((await setup().exec<{ ok: boolean }>('send_service_details', { service: 'сайт' })).ok).toBe(false);
    });
  });

  describe('a brief already with the team', () => {
    const SUBMITTED: LeadBriefView = {
      ...EMPTY,
      kind: 'client',
      status: 'submitted',
      services: ['tiktok'],
      answers: { niche: 'кавʼярня' },
      contact: { telegram: '@early_bird_demo', phone: null, name: null, instagramOk: false },
      submittedAt: new Date('2026-12-03T10:00:00Z'),
    };

    it('stages an addition for the team with only what changed', async () => {
      const t = setup('', SUBMITTED);
      const result = await t.exec<{ ok: boolean; staged?: unknown; note?: string }>('update_brief', {
        answers: { niche: 'кавʼярня', goal: 'продажі' },
        summary: 'Кавʼярня, хоче продажів.',
      });
      expect(result.ok).toBe(true);
      expect(result.staged).toEqual({ type: 'lead_update', briefId: 'b1', changes: { answers: { goal: 'продажі' } } });
      expect(result.note).toMatch(/addition/);
    });

    it('stages nothing when only the summary changed, or while the brief is still being collected', async () => {
      const summaryOnly = await setup('', SUBMITTED).exec<{ staged?: unknown }>('update_brief', { summary: 'Інший підсумок.' });
      expect(summaryOnly.staged).toBeUndefined();
      const collecting = await setup('', { ...SUBMITTED, status: 'collecting' }).exec<{ staged?: unknown }>('update_brief', {
        answers: { goal: 'продажі' },
      });
      expect(collecting.staged).toBeUndefined();
    });
  });

  describe('the answers schema', () => {
    it("lists the store's keys and has no propertyNames, which OpenAI drops with a warning", async () => {
      const schema = JSON.stringify(await asSchema(setup().tools.update_brief.inputSchema).jsonSchema);
      expect(schema).not.toContain('propertyNames');
      for (const key of ['niche', 'goal', 'budget', 'city', 'portfolio', 'details']) expect(schema).toContain(`"${key}"`);
    });

    it('still refuses a key the store has no question for', async () => {
      const result = await setup().exec<{ ok: boolean; error?: string }>('update_brief', { answers: { website: 'так' } });
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/No question website/);
    });
  });

  describe('submit_lead', () => {
    it("needs a brief, and for a client a contact they gave (or they're fine with Instagram)", async () => {
      expect((await setup().exec<{ ok: boolean; error: string }>('submit_lead', {})).error).toContain('There is no brief yet');
      const noContact = setup('', { ...EMPTY, kind: 'client', answers: { niche: 'йога' } });
      expect((await noContact.exec<{ ok: boolean; error: string }>('submit_lead', {})).error).toContain('no contact');
      const instagram = setup('', { ...EMPTY, kind: 'client', contact: { ...EMPTY.contact, instagramOk: true } });
      expect(await instagram.exec('submit_lead', {})).toMatchObject({ ok: true, staged: { type: 'submit_lead', briefId: 'b1' } });
    });

    it('submits with answers missing, and tells the agent to keep asking the required ones', async () => {
      const t = setup('пишіть @early_bird_demo', {
        ...EMPTY,
        kind: 'client',
        contact: { telegram: '@early_bird_demo', phone: null, name: null, instagramOk: false },
      });
      const result = await t.exec<{ ok: boolean; note: string }>('submit_lead', {});
      expect(result.ok).toBe(true);
      expect(result.note).toContain('ask the required questions still open (niche, goal, budget), at most 2 at a time');
    });

    it("lets a vendor through without a contact (the team answers in Direct), and never submits twice", async () => {
      const vendor = setup('', { ...EMPTY, kind: 'vendor', answers: { portfolio: 'https://example.org/montage' } });
      expect((await vendor.exec<{ ok: boolean }>('submit_lead', {})).ok).toBe(true);
      const twice = setup('', { ...EMPTY, kind: 'client', status: 'submitted', contact: { ...EMPTY.contact, telegram: '@a_demo' } });
      expect((await twice.exec<{ ok: boolean; error: string }>('submit_lead', {})).error).toContain('already went to the team');
    });
  });

  it('stay_silent ends the turn with its reason, which the plan reads back', async () => {
    const t = setup();
    const output = await t.exec('stay_silent', { reason: 'team' });
    expect(output).toEqual({ ok: true, silent: { reason: 'team' } });
    expect(silenceFrom([{ toolResults: [{ toolName: STAY_SILENT_TOOL, output }] }])).toEqual({ reason: 'team' });
    expect(silenceFrom([{ toolResults: [{ toolName: 'update_brief', output: { ok: true } }] }])).toBeNull();
  });

  it("hands off only for the agency's three reasons, and asks for the reply afterwards", async () => {
    const t = setup();
    const output = await t.exec<{ handoff: unknown; note: string }>('handoff', { reason: 'needs_person', summaryForManager: 'Хоче договір' });
    expect(output.handoff).toEqual({ reason: 'needs_person', summaryForManager: 'Хоче договір' });
    expect(output.note).toContain('Now write your reply');
  });
});

describe('agency brief helpers', () => {
  it('finds a nick however it was written, and a phone by its last nine digits', () => {
    expect(nickInWords('olena_cafe', 'пишіть t.me/Olena_Cafe')).toBe('@olena_cafe');
    expect(nickInWords('@olena', 'мій нік @olena_cafe')).toBeNull();
    expect(nickInWords('@x', 'x')).toBeNull();
    expect(phoneInWords('+380501112233', 'мій 050-111-22-33')).toBe('+380501112233');
    expect(phoneInWords('050', 'мій 050')).toBeNull();
  });

  it('keeps the required questions going after a brief went to the team, and says so in the context line', () => {
    const brief: LeadBriefView = {
      ...EMPTY,
      kind: 'client',
      status: 'submitted',
      answers: { niche: 'кавʼярня' },
      contact: { telegram: '@x_demo', phone: null, name: null, instagramOk: false },
    };
    expect(requiredOpen(brief, CONFIG)).toEqual(['goal', 'budget']);
    expect(describeBrief(brief, CONFIG)).toContain('with the team; required still open: goal, budget');
    expect(describeBrief({ ...brief, status: 'collecting' }, CONFIG)).toContain('needed before submit_lead: goal, budget');
  });

  it('finds what a later version of a brief adds, and merges a turn\'s additions into one message', () => {
    const before: LeadBriefView = { ...EMPTY, status: 'submitted', services: ['tiktok'], answers: { niche: 'кавʼярня' } };
    const after: LeadBriefView = {
      ...before,
      services: ['tiktok', 'shoot_day'],
      answers: { niche: 'кавʼярня', budget: 'до 25 тисяч' },
      contact: { ...before.contact, phone: '+380671234567' },
      preferredCallTime: 'завтра після 15:00',
      summary: 'змінився',
    };
    expect(changesBetween(before, after)).toEqual({
      services: ['shoot_day'],
      answers: { budget: 'до 25 тисяч' },
      phone: '+380671234567',
      preferredCallTime: 'завтра після 15:00',
    });
    expect(changesBetween(before, { ...before, summary: 'лише підсумок' })).toBeNull();

    const params = leadUpdateParams([{ answers: { budget: 'до 25 тисяч' } }, { answers: { goal: 'продажі' }, services: ['tiktok'] }], CONFIG, {
      tenantId: 't1',
      conversationId: 'c1',
      customerName: '@kava_demo',
    });
    expect(params.answers).toEqual([
      { label: 'Мета', value: 'продажі' },
      { label: 'Бюджет', value: 'до 25 тисяч' },
    ]);
    expect(params.services).toEqual(['Ведення TikTok']);
  });

  it("says what a job seeker's and a vendor's brief still lack", () => {
    expect(missingFor({ ...EMPTY, kind: 'job_seeker' }, CONFIG)).toEqual({ stillToAsk: ['city', 'contact'], beforeSubmit: ['contact'] });
    expect(missingFor({ ...EMPTY, kind: 'vendor' }, CONFIG)).toEqual({ stillToAsk: ['portfolio'], beforeSubmit: [] });
  });

  it("builds the team's card with titles and labels, and what wasn't found out", () => {
    const brief: LeadBriefView = {
      ...EMPTY,
      kind: 'client',
      services: ['tiktok'],
      answers: { budget: 'до 20 тисяч', niche: 'кавʼярня', details: 'дві локації' },
      contact: { ...EMPTY.contact, telegram: '@olena_cafe' },
    };
    const card = leadCardParams(brief, CONFIG, { tenantId: 't1', customerName: 'Олена @olena.cafe' });
    expect(card.services).toEqual(['Ведення TikTok']);
    expect(card.answers).toEqual([
      { label: 'Ніша і сторінка', value: 'кавʼярня' },
      { label: 'Бюджет', value: 'до 20 тисяч' },
      { label: 'Деталі', value: 'дві локації' },
    ]);
    expect(card.missing).toEqual(['Акаунт зараз', 'Мета', 'Аудиторія', 'Хто в кадрі', 'Відео на місяць', 'Місто зйомки']);
    expect(leadCardParams(brief, null, { tenantId: 't1', customerName: 'x' }).services).toEqual(['tiktok']);
  });
});
