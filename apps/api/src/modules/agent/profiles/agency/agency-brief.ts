import type { LeadChanges } from '../../agent.types';
import type { LeadKind } from '../../../leads/entities/lead-brief.entity';
import type { LeadBriefView } from '../../../leads/lead-brief.service';
import { findService, questionApplies, type AgencyConfig } from './agency-config';

/** Answer keys every brief may use besides the store's questions: a job seeker's city, a vendor's portfolio, anything else. */
export const RESERVED_ANSWER_KEYS = ['city', 'portfolio', 'details'] as const;

const RESERVED_LABELS: Record<string, string> = { city: 'Місто', portfolio: 'Портфоліо', details: 'Деталі' };
const CONTACT_LABEL = 'Telegram або телефон';

export const KIND_LABELS: Record<LeadKind, string> = { client: 'Клієнт', job_seeker: 'Кандидат', vendor: 'Підрядник' };

export function hasContact(brief: LeadBriefView | null): boolean {
  return !!(brief?.contact.telegram || brief?.contact.phone || brief?.contact.instagramOk);
}

/**
 * What the brief still lacks, as keys: `stillToAsk` is every unanswered question in the store's order (for a job
 * seeker their city, for a vendor their portfolio); `beforeSubmit` the required ones, plus `contact` where a
 * contact is needed (not for a vendor, whom the team answers here). A question tied to services
 * (`qualification[].services`) counts only once the brief names one of them.
 */
export function missingFor(
  brief: LeadBriefView | null,
  config: AgencyConfig,
): { stillToAsk: string[]; beforeSubmit: string[] } {
  const answers = brief?.answers ?? {};
  const contact = hasContact(brief) ? [] : ['contact'];
  switch (brief?.kind ?? 'client') {
    case 'vendor':
      return answers.portfolio ? { stillToAsk: [], beforeSubmit: [] } : { stillToAsk: ['portfolio'], beforeSubmit: [] };
    case 'job_seeker': {
      // Their city is asked only with the agency's form; without one, only their Telegram (the contact).
      const city = answers.city || !config.hiring.formUrl ? [] : ['city'];
      return { stillToAsk: [...city, ...contact], beforeSubmit: contact };
    }
    default: {
      const services = brief?.services ?? [];
      // A question the team said not to ask here is no longer open, required or not.
      const skipped = new Set(brief?.skipped ?? []);
      const open = config.qualification.filter((q) => !answers[q.key] && !skipped.has(q.key) && questionApplies(q, services));
      return {
        stillToAsk: [...open.map((q) => q.key), ...contact],
        beforeSubmit: [...open.filter((q) => q.required).map((q) => q.key), ...contact],
      };
    }
  }
}

/** The required questions a brief still lacks, the contact aside: what the agent keeps asking after submitting. */
export function requiredOpen(brief: LeadBriefView | null, config: AgencyConfig): string[] {
  return missingFor(brief, config).beforeSubmit.filter((k) => k !== 'contact');
}

/**
 * What `after` adds to `before` (the same brief): answers new or changed, services added, a new call time, a new
 * Telegram nick or phone. Null when nothing the team would want to hear changed; the summary doesn't count.
 */
export function changesBetween(before: LeadBriefView, after: LeadBriefView): LeadChanges | null {
  const changes: LeadChanges = {};
  const answers = Object.entries(after.answers).filter(([k, v]) => v && before.answers[k] !== v);
  if (answers.length > 0) changes.answers = Object.fromEntries(answers);
  const services = after.services.filter((s) => !before.services.includes(s));
  if (services.length > 0) changes.services = services;
  if (after.preferredCallTime && after.preferredCallTime !== before.preferredCallTime) {
    changes.preferredCallTime = after.preferredCallTime;
  }
  if (after.contact.telegram && after.contact.telegram !== before.contact.telegram) changes.telegram = after.contact.telegram;
  if (after.contact.phone && after.contact.phone !== before.contact.phone) changes.phone = after.contact.phone;
  return Object.keys(changes).length > 0 ? changes : null;
}

/**
 * A key's short name for the team: the question's label, else a reserved key's. Outside a client's brief (`kind`) a
 * reserved key keeps its own name: a job seeker's `city` is their city, not a store question that happens to share
 * the key («Місто зйомки»).
 */
export function labelFor(key: string, config: AgencyConfig, kind?: LeadKind | null): string {
  if (key === 'contact') return CONTACT_LABEL;
  if (kind && kind !== 'client' && RESERVED_LABELS[key]) return RESERVED_LABELS[key];
  return config.qualification.find((q) => q.key === key)?.label ?? RESERVED_LABELS[key] ?? key;
}

/** The brief as tools return it to the model. */
export function briefForModel(brief: LeadBriefView | null, config: AgencyConfig) {
  if (!brief) return null;
  return {
    status: brief.status === 'submitted' ? 'with the team' : 'collecting',
    kind: brief.kind,
    services: brief.services,
    answers: brief.answers,
    contact: brief.contact,
    preferredCallTime: brief.preferredCallTime,
    summary: brief.summary,
    detailsSent: brief.detailsSent,
    ...(brief.skipped?.length ? { notToAsk: brief.skipped } : {}),
    ...missingFor(brief, config),
  };
}

/** One line for the turn context: what the brief holds and what is still missing. */
export function describeBrief(brief: LeadBriefView | null, config: AgencyConfig): string {
  if (!brief) return 'Brief: nothing saved yet.';
  const { stillToAsk, beforeSubmit } = missingFor(brief, config);
  const answers = Object.entries(brief.answers).map(([k, v]) => `${k} = «${v}»`);
  const contact = [
    brief.contact.telegram && `Telegram ${brief.contact.telegram}`,
    brief.contact.phone && `phone ${brief.contact.phone}`,
    brief.contact.instagramOk && 'here in Instagram',
    brief.contact.name && `name ${brief.contact.name}`,
  ].filter(Boolean);
  return [
    `Brief: kind ${brief.kind ?? 'not set'}`,
    `services ${brief.services.join(', ') || 'none yet'}`,
    `answers ${answers.join('; ') || 'none yet'}`,
    `contact ${contact.join(', ') || 'none yet'}`,
    ...(brief.preferredCallTime ? [`call time «${brief.preferredCallTime}»`] : []),
    ...(brief.skipped?.length ? [`not to ask (the team said so): ${brief.skipped.join(', ')}`] : []),
    `still to ask: ${stillToAsk.join(', ') || 'nothing'}`,
    brief.status === 'submitted'
      ? `with the team; required still open: ${requiredOpen(brief, config).join(', ') || 'nothing'}`
      : `needed before submit_lead: ${beforeSubmit.join(', ') || 'nothing'}`,
  ].join('; ') + '.';
}

const NICK = /^[a-z][a-z0-9_]{3,31}$/i;

/** «@olena_cafe», «olena_cafe», «t.me/olena_cafe» → «olena_cafe»; null when it isn't a Telegram nick. */
export function normalizeNick(raw: string): string | null {
  const nick = raw.trim().replace(/^https?:\/\//i, '').replace(/^t\.me\//i, '').replace(/^@/, '');
  return NICK.test(nick) ? nick.toLowerCase() : null;
}

/** The nick as the contact wrote it in `words` (with or without @, or in a t.me link); null when it isn't there. */
export function nickInWords(raw: string, words: string): string | null {
  const nick = normalizeNick(raw);
  if (!nick) return null;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])@?${nick}(?![\\p{L}\\p{N}_])`, 'iu');
  return pattern.test(words) ? `@${nick}` : null;
}

/** The phone, if its last nine digits are a phone number in `words` however it was written; null otherwise. */
export function phoneInWords(raw: string, words: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 15) return null;
  const tail = digits.slice(-9);
  const candidates: string[] = words.match(/\+?\d[\d\s().-]{7,}\d/g) ?? [];
  return candidates.some((c) => c.replace(/\D/g, '').endsWith(tail)) ? raw.trim() : null;
}

/** What the team's card shows (`TelegramService.leadCardMessage`). */
export interface LeadCardParams {
  tenantId: string;
  conversationId: string;
  kind: LeadKind;
  customerName: string;
  services: string[];
  referral: boolean;
  answers: Array<{ label: string; value: string }>;
  missing: string[];
  contact: { telegram: string | null; phone: string | null; name: string | null; instagramOk: boolean };
  preferredCallTime: string | null;
  summary: string | null;
}

/** What the team's «➕ Доповнення до заявки» shows (`TelegramService.leadUpdateMessage`). */
export interface LeadUpdateParams {
  tenantId: string;
  conversationId: string;
  customerName: string;
  services: string[];
  answers: Array<{ label: string; value: string }>;
  preferredCallTime: string | null;
  telegram: string | null;
  phone: string | null;
}

/**
 * The addition for one brief, from this turn's changes merged in order: labels and titles from the config. `kind`:
 * the brief's, so a job seeker's or a vendor's reserved keys keep their own labels.
 */
export function leadUpdateParams(
  changes: LeadChanges[],
  config: AgencyConfig | null,
  { kind, ...meta }: { tenantId: string; conversationId: string; customerName: string; kind?: LeadKind | null },
): LeadUpdateParams {
  const merged: LeadChanges = {};
  for (const c of changes) {
    if (c.answers) merged.answers = { ...merged.answers, ...c.answers };
    if (c.services) merged.services = [...new Set([...(merged.services ?? []), ...c.services])];
    if (c.preferredCallTime) merged.preferredCallTime = c.preferredCallTime;
    if (c.telegram) merged.telegram = c.telegram;
    if (c.phone) merged.phone = c.phone;
  }
  const answers = merged.answers ?? {};
  const order = [
    ...(config?.qualification ?? []).map((q) => q.key).filter((k) => answers[k]),
    ...Object.keys(answers).filter((k) => !config?.qualification.some((q) => q.key === k)),
  ];
  return {
    ...meta,
    services: (merged.services ?? []).map((key) => (config ? findService(config, key)?.title : undefined) ?? key),
    answers: order.map((key) => ({ label: config ? labelFor(key, config, kind) : key, value: answers[key] })),
    preferredCallTime: merged.preferredCallTime ?? null,
    telegram: merged.telegram ?? null,
    phone: merged.phone ?? null,
  };
}

/** The card for a brief: service titles and question labels from the config (keys when it can't be read). */
export function leadCardParams(
  brief: LeadBriefView,
  config: AgencyConfig | null,
  meta: { tenantId: string; customerName: string },
): LeadCardParams {
  const label = (key: string) => (config ? labelFor(key, config, brief.kind) : key);
  const known = new Set(config ? config.qualification.map((q) => q.key) : []);
  const ordered = [
    ...(config?.qualification ?? []).map((q) => q.key).filter((k) => brief.answers[k]),
    ...Object.keys(brief.answers).filter((k) => !known.has(k)),
  ];
  return {
    tenantId: meta.tenantId,
    conversationId: brief.conversationId,
    kind: brief.kind ?? 'client',
    customerName: meta.customerName,
    services: brief.services.map((key) => (config ? findService(config, key)?.title : undefined) ?? key),
    referral: brief.referral,
    answers: ordered.map((key) => ({ label: label(key), value: brief.answers[key] })),
    missing: config ? missingFor(brief, config).stillToAsk.filter((k) => k !== 'contact').map(label) : [],
    contact: brief.contact,
    preferredCallTime: brief.preferredCallTime,
    summary: brief.summary,
  };
}
