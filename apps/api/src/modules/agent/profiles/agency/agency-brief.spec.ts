import { DEMO_AGENCY_CONFIG } from '../../../../scripts/seed/knowledge/demo-agency';
import type { LeadBriefView } from '../../../leads/lead-brief.service';
import { describeBrief, leadCardParams, missingFor, requiredOpen } from './agency-brief';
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
