import { DEMO_AGENCY_CONFIG } from '../../../../scripts/seed/knowledge/demo-agency';
import type { LeadBriefView } from '../../../leads/lead-brief.service';
import { describeBrief, labelFor, leadCardParams, leadUpdateParams, missingFor, requiredOpen } from './agency-brief';
import { parseAgencyConfig, type AgencyConfig } from './agency-config';

/** The demo config with its budget question asked only for the monthly services, not a consultation. */
const SCOPED: AgencyConfig = (() => {
  const raw = structuredClone(DEMO_AGENCY_CONFIG) as unknown as { qualification: Array<{ key: string; services?: string[] }> };
  raw.qualification.find((q) => q.key === 'budget')!.services = ['tiktok', 'instagram'];
  const parsed = parseAgencyConfig(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join('; '));
  return parsed.config;
})();

const brief = (services: string[], answers: Record<string, string> = {}): LeadBriefView => ({
  id: 'b1',
  conversationId: 'c1',
  kind: 'client',
  status: 'collecting',
  services,
  answers,
  referral: false,
  contact: { telegram: null, phone: null, name: null, instagramOk: false },
  preferredCallTime: null,
  summary: null,
  detailsSent: [],
  submittedAt: null,
});

describe('missingFor with questions tied to services', () => {
  it('leaves a scoped question out until the brief names one of its services', () => {
    expect(missingFor(brief([]), SCOPED).beforeSubmit).toEqual(['niche', 'goal', 'contact']);
    expect(missingFor(brief(['consultation']), SCOPED).beforeSubmit).toEqual(['niche', 'goal', 'contact']);
    expect(missingFor(brief(['consultation', 'tiktok']), SCOPED).beforeSubmit).toEqual(['niche', 'goal', 'budget', 'contact']);
    expect(missingFor(brief(['tiktok']), SCOPED).stillToAsk).toContain('budget');
  });

  it("doesn't keep asking a consultation lead for a budget after the brief goes to the team", () => {
    const consultation = { ...brief(['consultation'], { niche: 'йога', goal: 'клієнти' }), status: 'submitted' as const };
    expect(requiredOpen(consultation, SCOPED)).toEqual([]);
    expect(describeBrief(consultation, SCOPED)).toContain('required still open: nothing');
    const card = leadCardParams(consultation, SCOPED, { tenantId: 't1', customerName: 'Ірина' });
    expect(card.missing).not.toContain('Бюджет');
  });

  it('asks every question of a store whose questions are for every service, as before', () => {
    const plain = parseAgencyConfig(DEMO_AGENCY_CONFIG);
    if (!plain.ok) throw new Error(plain.errors.join('; '));
    expect(missingFor(brief(['consultation']), plain.config).beforeSubmit).toEqual(['niche', 'goal', 'budget', 'contact']);
  });
});

describe('a job seeker', () => {
  const seeker = (config: AgencyConfig, answers: Record<string, string> = {}) =>
    missingFor({ ...brief([], answers), kind: 'job_seeker' }, config);

  it('is asked their city and Telegram when the agency has a form, and only their Telegram without one', () => {
    expect(seeker(SCOPED)).toEqual({ stillToAsk: ['city', 'contact'], beforeSubmit: ['contact'] });
    expect(seeker(SCOPED, { city: 'Львів' }).stillToAsk).toEqual(['contact']);
    const noForm: AgencyConfig = { ...SCOPED, hiring: { reply: SCOPED.hiring.reply } };
    expect(seeker(noForm)).toEqual({ stillToAsk: ['contact'], beforeSubmit: ['contact'] });
  });
});

describe('questions the team said not to ask (stage 6)', () => {
  it('leaves a skipped question out of what is still to ask, required or not, and names it in the context', () => {
    const plain = parseAgencyConfig(DEMO_AGENCY_CONFIG);
    if (!plain.ok) throw new Error(plain.errors.join('; '));
    const skipped: LeadBriefView = { ...brief(['tiktok']), skipped: ['goal', 'budget'] };
    expect(missingFor(skipped, plain.config).beforeSubmit).toEqual(['niche', 'contact']);
    expect(missingFor(skipped, plain.config).stillToAsk).not.toContain('goal');
    expect(describeBrief(skipped, plain.config)).toContain('not to ask (the team said so): goal, budget');
    expect(describeBrief(brief(['tiktok']), plain.config)).not.toContain('not to ask');
  });
});

describe("a reserved key's label outside a client's brief", () => {
  // The demo store asks clients «У якому місті знімаємо?» under the key `city`, labelled «Місто зйомки».
  it("keeps a job seeker's and a vendor's city their own, and a client's the store question's", () => {
    expect(labelFor('city', SCOPED)).toBe('Місто зйомки');
    expect(labelFor('city', SCOPED, 'client')).toBe('Місто зйомки');
    expect(labelFor('city', SCOPED, 'job_seeker')).toBe('Місто');
    expect(labelFor('city', SCOPED, 'vendor')).toBe('Місто');
    // A store question that isn't a reserved key keeps its label whoever answers it.
    expect(labelFor('budget', SCOPED, 'job_seeker')).toBe('Бюджет');
  });

  it('labels the card and an addition by the kind of the brief', () => {
    const seeker: LeadBriefView = { ...brief([], { city: 'Львів' }), kind: 'job_seeker' };
    expect(leadCardParams(seeker, SCOPED, { tenantId: 't1', customerName: 'Марко' }).answers).toEqual([{ label: 'Місто', value: 'Львів' }]);
    const client: LeadBriefView = brief(['tiktok'], { city: 'Київ' });
    expect(leadCardParams(client, SCOPED, { tenantId: 't1', customerName: 'Ірина' }).answers).toEqual([{ label: 'Місто зйомки', value: 'Київ' }]);

    const meta = { tenantId: 't1', conversationId: 'c1', customerName: 'Марко' };
    const update = leadUpdateParams([{ answers: { city: 'Львів' } }], SCOPED, { ...meta, kind: 'job_seeker' });
    expect(update.answers).toEqual([{ label: 'Місто', value: 'Львів' }]);
    expect(update).not.toHaveProperty('kind');
    expect(leadUpdateParams([{ answers: { city: 'Київ' } }], SCOPED, meta).answers).toEqual([{ label: 'Місто зйомки', value: 'Київ' }]);
  });
});
