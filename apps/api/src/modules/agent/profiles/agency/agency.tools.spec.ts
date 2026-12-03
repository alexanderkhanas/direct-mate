import { DEMO_AGENCY_CONFIG } from '../../../../scripts/seed/knowledge/demo-agency';
import { applyPatch, type BriefPatch, type LeadBriefView } from '../../../leads/lead-brief.service';
import { leadCardParams, missingFor, nickInWords, phoneInWords } from './agency-brief';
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
function setup(contactWords = '', start: LeadBriefView | null = null) {
  let brief = start;
  const briefs = {
    current: jest.fn(async () => brief),
    update: jest.fn(async (_scope: unknown, patch: BriefPatch) => {
      brief = applyPatch(brief ?? EMPTY, patch);
      return brief;
    }),
  };
  const tools = buildAgencyTools({ briefs }, { scope: SCOPE, config: CONFIG, contactWords });
  const exec = <R = Record<string, unknown>>(name: keyof typeof tools, input: unknown) =>
    (tools[name] as unknown as { execute: (i: unknown, o: never) => Promise<R> }).execute(input, CALL);
  return { tools, exec, briefs, brief: () => brief };
}

describe('the agency tools', () => {
  it('are these, in this order', () => {
    expect(Object.keys(setup().tools)).toEqual(['update_brief', 'send_service_details', 'submit_lead', 'stay_silent', 'handoff']);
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

  describe('submit_lead', () => {
    it("needs a brief, and for a client a contact they gave (or they're fine with Instagram)", async () => {
      expect((await setup().exec<{ ok: boolean; error: string }>('submit_lead', {})).error).toContain('There is no brief yet');
      const noContact = setup('', { ...EMPTY, kind: 'client', answers: { niche: 'йога' } });
      expect((await noContact.exec<{ ok: boolean; error: string }>('submit_lead', {})).error).toContain('no contact');
      const instagram = setup('', { ...EMPTY, kind: 'client', contact: { ...EMPTY.contact, instagramOk: true } });
      expect(await instagram.exec('submit_lead', {})).toMatchObject({ ok: true, staged: { type: 'submit_lead', briefId: 'b1' } });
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
