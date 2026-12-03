import { z } from 'zod';
import { BANNED_PHRASES } from '../../guards/style-guide.uk';

/**
 * An agency store's configuration, `flow_config.agency` (docs/agency-agent/design.md §3.2): its services and price
 * anchors, what to find out, what it doesn't do, the call, job seekers and vendors, campaigns, links and style.
 *
 * Parsed strictly, on every turn (and by the admin on save, stage 2b): an unknown key or a malformed value makes
 * the config invalid, and an invalid config makes every turn silent (`config_invalid`). Nothing falls back to a
 * default the owner didn't write. Free-text facts (terms, payment, how the work goes) stay in the store notes.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const KEY = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/, 'lowercase latin letters, digits and _, starting with a letter');
const HTTPS_URL = z.string().trim().max(300).regex(/^https:\/\/\S+$/, 'an https:// link');
const HH_MM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** Banned phrases a store may allow because its managers do say them. Russisms stay banned. */
export const ALLOWABLE_STYLE_RULES = BANNED_PHRASES.map((r) => r.id) as [string, ...string[]];
export const DEFAULT_QUESTIONS_PER_MESSAGE = 2;

const price = z.strictObject({
  amount: z.number().int().positive().max(100_000_000),
  currency: z.enum(['UAH', 'USD']),
  /** A starting price: written «від …». */
  from: z.boolean().optional(),
  /** «на місяць», «за день», «60 хв». */
  unit: text(40).optional(),
});

const service = z.strictObject({
  key: KEY,
  title: text(80),
  /** Other names customers use for it. */
  aliases: z.array(text(60)).max(20).default([]),
  prices: z.array(price).min(1).max(6),
  summary: text(400),
  /** «Що входить», sent word for word by send_service_details. */
  includesText: text(1500).optional(),
  packages: z
    .array(z.strictObject({ title: text(60), prices: z.array(price).min(1).max(3), includes: text(400).optional() }))
    .max(6)
    .optional(),
});

export const agencyConfigSchema = z
  .strictObject({
    services: z.array(service).min(1).max(12),
    notOffered: z
      .array(
        z.strictObject({
          what: text(80),
          reply: text(400).optional(),
          referral: z.strictObject({ name: text(80), url: HTTPS_URL }).optional(),
        }),
      )
      .max(20)
      .default([]),
    /** Where the agency shoots. */
    cities: z.array(text(40)).min(1).max(10),
    /** What to find out from a prospective client, in this order. `label` is the short name on the team's card. */
    qualification: z
      .array(z.strictObject({ key: KEY, label: text(40), ask: text(200), required: z.boolean() }))
      .min(1)
      .max(12),
    call: z.strictObject({
      with: text(80),
      minutes: z.number().int().min(5).max(120),
      // Slot rules, for when a calendar is connected (stage 4).
      days: z.array(z.enum(DAYS)).min(1).max(7).optional(),
      from: HH_MM.optional(),
      to: HH_MM.optional(),
      minNoticeHours: z.number().int().min(0).max(168).optional(),
      daysAhead: z.number().int().min(1).max(60).optional(),
      perDay: z.number().int().min(1).max(20).optional(),
      afterBooking: text(300).optional(),
    }),
    hiring: z.strictObject({ reply: text(500), formUrl: HTTPS_URL }),
    vendor: z.strictObject({ reply: text(500) }),
    campaigns: z
      .array(z.strictObject({ keywords: z.array(text(40)).min(1).max(5), instruction: text(500) }))
      .max(10)
      .default([]),
    links: z.array(z.strictObject({ key: KEY, title: text(60), url: HTTPS_URL })).max(20).default([]),
    style: z
      .strictObject({
        maxReplyChars: z.number().int().min(300).max(1500).optional(),
        allowRules: z.array(z.enum(ALLOWABLE_STYLE_RULES)).max(10).optional(),
        /** How many questions one message may ask: some agencies send five or six, numbered. */
        questionsPerMessage: z.number().int().min(1).max(6).default(DEFAULT_QUESTIONS_PER_MESSAGE),
      })
      .default({ questionsPerMessage: DEFAULT_QUESTIONS_PER_MESSAGE }),
    /** Who the agent doesn't answer and how long it waits (stage 3a): parsed, not used yet. */
    engagement: z
      .strictObject({
        neverAnswer: z.array(text(60)).max(500).default([]),
        replyDelaySeconds: z.number().int().min(5).max(300).optional(),
      })
      .optional(),
  })
  .superRefine((config, ctx) => {
    const once = (values: string[], path: string, what: string) => {
      const seen = new Set<string>();
      for (const value of values) {
        const key = value.trim().toLowerCase();
        if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [path], message: `${what} «${value}» appears twice` });
        seen.add(key);
      }
    };
    once(config.services.map((s) => s.key), 'services', 'Service key');
    once(config.services.flatMap((s) => [s.title, ...s.aliases]), 'services', 'Service name');
    once(config.qualification.map((q) => q.key), 'qualification', 'Question key');
    once(config.links.map((l) => l.key), 'links', 'Link key');
    once(config.campaigns.flatMap((c) => c.keywords), 'campaigns', 'Campaign code word');
    if (config.call.from && config.call.to && config.call.from >= config.call.to) {
      ctx.addIssue({ code: 'custom', path: ['call'], message: 'call.from must be before call.to' });
    }
  });

export type AgencyConfig = z.infer<typeof agencyConfigSchema>;
export type AgencyService = AgencyConfig['services'][number];
export type AgencyPrice = AgencyService['prices'][number];

export type AgencyConfigResult = { ok: true; config: AgencyConfig } | { ok: false; errors: string[] };

/** `flow_config.agency`, validated; the errors name the field («services.2.prices.0.currency: …»). */
export function parseAgencyConfig(raw: unknown): AgencyConfigResult {
  if (raw == null) return { ok: false, errors: ['flow_config.agency is missing'] };
  const parsed = agencyConfigSchema.safeParse(raw);
  if (parsed.success) return { ok: true, config: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((issue) => `${issue.path.map(String).join('.') || '(config)'}: ${issue.message}`),
  };
}

/** A service by its key, title or another name customers use, ignoring case. */
export function findService(config: AgencyConfig, ref: string): AgencyService | null {
  const wanted = ref.trim().toLowerCase();
  if (!wanted) return null;
  return (
    config.services.find((s) => s.key === wanted) ??
    config.services.find((s) => [s.title, ...s.aliases].some((name) => name.trim().toLowerCase() === wanted)) ??
    null
  );
}

/** «від 18 000 грн на місяць», «$800», «2 500 грн / 60 хв»: a price as the agency states it. */
export function formatPrice(price: AgencyPrice): string {
  const amount = price.amount.toLocaleString('en-US').replace(/,/g, ' ');
  const money = price.currency === 'USD' ? `$${amount}` : `${amount} грн`;
  return `${price.from ? 'від ' : ''}${money}${price.unit ? ` ${price.unit}` : ''}`;
}

/** Every owner-written text in the config: what the guard treats like the store notes (numbers, links, offers). */
export function configTexts(config: AgencyConfig): string[] {
  return [
    ...config.services.flatMap((s) => [
      s.title,
      ...s.aliases,
      s.summary,
      s.includesText ?? '',
      ...s.prices.map(formatPrice),
      ...(s.packages ?? []).flatMap((p) => [p.title, p.includes ?? '', ...p.prices.map(formatPrice)]),
    ]),
    ...config.notOffered.flatMap((n) => [n.what, n.reply ?? '', n.referral?.name ?? '', n.referral?.url ?? '']),
    config.call.with,
    config.call.afterBooking ?? '',
    config.hiring.reply,
    config.hiring.formUrl,
    config.vendor.reply,
    ...config.campaigns.flatMap((c) => [...c.keywords, c.instruction]),
    ...config.links.flatMap((l) => [l.title, l.url]),
  ].filter((t) => t.trim().length > 0);
}

/** Every configured amount, from the services and their packages. */
export function configAmounts(config: AgencyConfig): number[] {
  return config.services.flatMap((s) => [
    ...s.prices.map((p) => p.amount),
    ...(s.packages ?? []).flatMap((p) => p.prices.map((x) => x.amount)),
  ]);
}

/** The campaign code words that appear in the contact's words, as whole words. */
export function campaignCodesIn(words: string, config: AgencyConfig): string[] {
  const found: string[] = [];
  for (const campaign of config.campaigns) {
    for (const keyword of campaign.keywords) {
      const escaped = keyword.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(words)) found.push(keyword);
    }
  }
  return found;
}
