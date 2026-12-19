import { z } from 'zod';
import { BANNED_PHRASES } from '../../guards/style-guide.uk';

/**
 * An agency store's configuration, `flow_config.agency` (docs/agency-agent/design.md §3.2): its services and their
 * prices, what to find out, what it doesn't do, the call, job seekers and vendors, campaigns, links and style.
 *
 * Parsed strictly, on every turn and by `PATCH /engine/config` on save (which refuses an invalid one with its
 * `issues`): an unknown key or a malformed value makes the config invalid, and an invalid config makes every turn
 * silent (`config_invalid`). Nothing falls back to a default the owner didn't write. Free-text facts (terms,
 * payment, how the work goes) stay in the store notes. A service saved without its prices or summary is a draft:
 * valid, but left out of what the agent sees (`readyConfig`).
 */

const text = (max: number) => z.string().trim().min(1).max(max);
/** A text the owner may leave empty for now: saved as '', and what depends on it waits until it is written. */
const optionalText = (max: number) => z.string().trim().max(max).default('');
const KEY = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/, 'lowercase latin letters, digits and _, starting with a letter');
const HTTPS_URL = z.string().trim().max(300).regex(/^https:\/\/\S+$/, 'an https:// link');
const HH_MM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** A reminder to a quiet lead (stage 7): at most this many hours after the agent's message, and these hours by default. */
export const FOLLOW_UP_MAX_AFTER_HOURS = 20;
export const FOLLOW_UP_FROM = '10:00';
export const FOLLOW_UP_TO = '20:00';

/** The reminder hours: `from` at least an hour before `to`, both HH:MM. */
function followUpHoursValid(from: string, to: string): boolean {
  return minutesOf(to) - minutesOf(from) >= 60;
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** Banned phrases a store may allow because its managers do say them. Russisms stay banned. */
export const ALLOWABLE_STYLE_RULES = BANNED_PHRASES.map((r) => r.id) as [string, ...string[]];
export const DEFAULT_QUESTIONS_PER_MESSAGE = 2;

/** How long a service's «Ціни» may be. */
export const PRICES_MAX = 800;
/** How many services a store may list. A draft costs nothing; a ready one adds its lines to every turn's prompt. */
export const SERVICES_MAX = 30;

const service = z.strictObject({
  key: KEY,
  title: text(80),
  /** Other names customers use for it. */
  aliases: z.array(text(60)).max(20).default([]),
  /**
   * Its prices as the agency states them to a client, in its own words: «від 18 000 грн на місяць», a package per
   * line, what a price is for, «рахуємо після брифу». A text, not amounts: agencies price by package, volume and
   * condition, and the agent quotes it as written. The grounding check reads its numbers like the notes'.
   * (Structured amounts and packages until migration 1782600000000, `legacy-prices.ts`.) May be empty: the service
   * is then a draft (`isReadyService`).
   */
  prices: optionalText(PRICES_MAX),
  /** What it is, in a sentence. With the prices, what makes the service ready: see `isReadyService`. */
  summary: optionalText(400),
  /** «Що входить», sent word for word by send_service_details. */
  includesText: text(1500).optional(),
});

export const agencyConfigSchema = z
  .strictObject({
    services: z.array(service).min(1).max(SERVICES_MAX),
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
    /**
     * What to find out from a prospective client, in this order. `label` is the short name on the team's card.
     * `services`: asked only once the brief names one of these services (keys); absent or empty, for every service.
     */
    qualification: z
      .array(
        z.strictObject({
          key: KEY,
          label: text(40),
          ask: text(200),
          required: z.boolean(),
          services: z.array(KEY).max(SERVICES_MAX).optional(),
        }),
      )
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
    /** Job seekers: the agency's reply, and its form when it has one (without it, the agent asks only their Telegram). */
    hiring: z.strictObject({ reply: text(500), formUrl: HTTPS_URL.optional() }),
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
        /**
         * The agent introduces itself as the agency's AI assistant (the welcome line) and may say so unprompted. Off
         * (stage 3d): no welcome line, it writes as the agency and doesn't bring it up. Either way it never claims to
         * be a person and answers truthfully when sincerely asked.
         */
        announceAi: z.boolean().default(true),
      })
      .default({ questionsPerMessage: DEFAULT_QUESTIONS_PER_MESSAGE, announceAi: true }),
    /**
     * Who the agent never answers (Instagram usernames, with or without @, or profile links) and how long it waits
     * after a contact's last message before answering (stage 3a, `EngagementService` and the Instagram reply timer).
     */
    engagement: z
      .strictObject({
        neverAnswer: z.array(text(60)).max(500).default([]),
        replyDelaySeconds: z.number().int().min(5).max(300).optional(),
        /**
         * Replies go out a random number of minutes after the contact's message, between these two («2–15», so an
         * answer doesn't arrive at once like a bot's; stage 6). `replyDelaySeconds` stays the short wait for a burst.
         */
        replyDelayMinutes: z
          .strictObject({ min: z.number().int().min(0).max(60), max: z.number().int().min(1).max(120) })
          .optional(),
        /** How long the agent stays out of a chat after a manager's message there (stage 3b). Default 6. */
        managerPauseHours: z.number().int().min(1).max(168).optional(),
        /**
         * One reminder to a lead who stopped answering (stage 7, `FollowUpsService`): `afterHours` after the agent's
         * last message, only between `from` and `to` store time (10:00–20:00 when absent). Absent: no reminders.
         */
        followUp: z
          .strictObject({
            afterHours: z.number().int().min(1).max(FOLLOW_UP_MAX_AFTER_HOURS),
            from: HH_MM.optional(),
            to: HH_MM.optional(),
          })
          .optional(),
      })
      .optional(),
  })
  .superRefine((config, ctx) => {
    // Reported on the second of the two, so the admin can show it next to that field.
    const once = (entries: Array<{ value: string; path: Array<string | number> }>, what: string) => {
      const seen = new Set<string>();
      for (const { value, path } of entries) {
        const key = value.trim().toLowerCase();
        if (seen.has(key)) {
          ctx.addIssue({ code: 'custom', path, message: `${what} «${value}» appears twice`, params: { duplicate: value } });
        }
        seen.add(key);
      }
    };
    once(config.services.map((s, i) => ({ value: s.key, path: ['services', i, 'key'] })), 'Service key');
    once(
      config.services.flatMap((s, i) => [
        { value: s.title, path: ['services', i, 'title'] },
        ...s.aliases.map((alias, j) => ({ value: alias, path: ['services', i, 'aliases', j] })),
      ]),
      'Service name',
    );
    once(config.qualification.map((q, i) => ({ value: q.key, path: ['qualification', i, 'key'] })), 'Question key');
    once(config.links.map((l, i) => ({ value: l.key, path: ['links', i, 'key'] })), 'Link key');
    once(
      config.campaigns.flatMap((c, i) => c.keywords.map((k, j) => ({ value: k, path: ['campaigns', i, 'keywords', j] }))),
      'Campaign code word',
    );
    if (config.call.from && config.call.to && config.call.from >= config.call.to) {
      ctx.addIssue({ code: 'custom', path: ['call', 'to'], message: 'call.from must be before call.to', params: { order: true } });
    }
    const delay = config.engagement?.replyDelayMinutes;
    if (delay && delay.min > delay.max) {
      ctx.addIssue({
        code: 'custom',
        path: ['engagement', 'replyDelayMinutes', 'max'],
        message: 'replyDelayMinutes.min must not be above max',
        params: { order: true },
      });
    }
    const followUp = config.engagement?.followUp;
    if (followUp && !followUpHoursValid(followUp.from ?? FOLLOW_UP_FROM, followUp.to ?? FOLLOW_UP_TO)) {
      ctx.addIssue({
        code: 'custom',
        path: ['engagement', 'followUp', 'to'],
        message: 'followUp.from must be at least an hour before followUp.to',
        params: { order: true },
      });
    }
    const serviceKeys = new Set(config.services.map((s) => s.key));
    config.qualification.forEach((q, i) =>
      (q.services ?? []).forEach((key, j) => {
        if (!serviceKeys.has(key)) {
          ctx.addIssue({
            code: 'custom',
            path: ['qualification', i, 'services', j],
            message: `Question «${q.key}» is tied to a service that doesn't exist: «${key}»`,
            params: { unknownService: key },
          });
        }
      }),
    );
  });

/** A question tied to services counts once the brief names one of them; one for every service always counts. */
export function questionApplies(question: { services?: string[] }, briefServices: readonly string[]): boolean {
  return !question.services?.length || question.services.some((key) => briefServices.includes(key));
}

export type AgencyConfig = z.infer<typeof agencyConfigSchema>;
export type AgencyService = AgencyConfig['services'][number];

/**
 * One problem with a config, for the admin to show next to its field: the path dotted («services.2.prices»,
 * '' for the config itself), zod's code («too_small», «invalid_format», «custom»…) and the limits it names.
 * `params.duplicate` marks a name, key or code word used twice.
 */
export interface AgencyConfigIssue {
  path: string;
  code: string;
  message: string;
  minimum?: number;
  maximum?: number;
  /** What the limit counts: «string» (characters), «array» (items), «number». */
  origin?: string;
  /** An unknown key's name (`unrecognized_keys`). */
  keys?: string[];
  params?: Record<string, unknown>;
}

export type AgencyConfigResult =
  | { ok: true; config: AgencyConfig }
  | { ok: false; errors: string[]; issues: AgencyConfigIssue[] };

const MISSING = 'flow_config.agency is missing';

function issueOf(issue: z.core.$ZodIssue): AgencyConfigIssue {
  const fields = issue as unknown as Record<string, unknown>;
  const number = (key: string) => (typeof fields[key] === 'number' ? (fields[key] as number) : undefined);
  const keys = Array.isArray(fields.keys) ? fields.keys.map(String) : undefined;
  const params = fields.params && typeof fields.params === 'object' ? (fields.params as Record<string, unknown>) : undefined;
  return {
    path: issue.path.map(String).join('.'),
    code: issue.code,
    message: issue.message,
    ...(number('minimum') !== undefined && { minimum: number('minimum') }),
    ...(number('maximum') !== undefined && { maximum: number('maximum') }),
    ...(typeof fields.origin === 'string' && { origin: fields.origin }),
    ...(keys && { keys }),
    ...(params && { params }),
  };
}

/** `flow_config.agency`, validated; the errors name the field («services.2.prices: …»). */
export function parseAgencyConfig(raw: unknown): AgencyConfigResult {
  if (raw == null) return { ok: false, errors: [MISSING], issues: [{ path: '', code: 'missing', message: MISSING }] };
  const parsed = agencyConfigSchema.safeParse(raw);
  if (parsed.success) return { ok: true, config: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((issue) => `${issue.path.map(String).join('.') || '(config)'}: ${issue.message}`),
    issues: parsed.error.issues.map(issueOf),
  };
}

/**
 * A service the agent may offer: it has its prices and a sentence on what it is. One without either is a draft the
 * owner saved to finish later: the agent doesn't see it (`readyConfig`), and the screen still knows its names.
 */
export function isReadyService(service: AgencyService): boolean {
  return service.prices.trim().length > 0 && service.summary.trim().length > 0;
}

/**
 * The config as the agent sees it: only the ready services, and the questions still tied to one of them (a question
 * tied only to drafts is never asked; one for every service stays). The same object when nothing is a draft. Its
 * `services` may be empty: the agent then stays silent (`no_ready_services`).
 */
export function readyConfig(config: AgencyConfig): AgencyConfig {
  const services = config.services.filter(isReadyService);
  if (services.length === config.services.length) return config;
  const keys = new Set(services.map((s) => s.key));
  return {
    ...config,
    services,
    qualification: config.qualification.flatMap((q) => {
      if (!q.services?.length) return [q];
      const tied = q.services.filter((key) => keys.has(key));
      return tied.length > 0 ? [{ ...q, services: tied }] : [];
    }),
  };
}

/**
 * What a stored config is to the agent: `missing`, `invalid` (doesn't parse), `drafts` (parses, but every service is
 * a draft, so the agent stays silent) or `valid`. Only `valid` lets an agency store go active.
 */
export function agencyConfigState(raw: unknown): 'missing' | 'invalid' | 'drafts' | 'valid' {
  if (raw == null) return 'missing';
  const parsed = parseAgencyConfig(raw);
  if (!parsed.ok) return 'invalid';
  return parsed.config.services.some(isReadyService) ? 'valid' : 'drafts';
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

/**
 * Every owner-written text in the config: what the guard treats like the store notes (numbers, links, offers). The
 * services' prices are among them: a price the agent may quote is a number written there.
 */
export function configTexts(config: AgencyConfig): string[] {
  return [
    ...config.services.flatMap((s) => [s.title, ...s.aliases, s.prices, s.summary, s.includesText ?? '']),
    ...config.notOffered.flatMap((n) => [n.what, n.reply ?? '', n.referral?.name ?? '', n.referral?.url ?? '']),
    config.call.with,
    config.call.afterBooking ?? '',
    config.hiring.reply,
    config.hiring.formUrl ?? '',
    config.vendor.reply,
    ...config.campaigns.flatMap((c) => [...c.keywords, c.instruction]),
    ...config.links.flatMap((l) => [l.title, l.url]),
  ].filter((t) => t.trim().length > 0);
}

/**
 * `engagement.replyDelaySeconds` (an integer 5–300) read straight from a stored config, without parsing the rest:
 * the Instagram reply timer reads it on every message, and a config broken elsewhere is silent anyway. Null when
 * it isn't set or isn't valid.
 */
export function replyDelayOf(raw: unknown): number | null {
  const value = engagementField(raw, 'replyDelaySeconds');
  return typeof value === 'number' && Number.isInteger(value) && value >= 5 && value <= 300 ? value : null;
}

/**
 * `engagement.replyDelayMinutes` read straight from a stored config, like `replyDelayOf`: whole minutes, `min` 0–60,
 * `max` 1–120, `min` not above `max`. Null when it isn't set or isn't valid: the reply then waits only the short delay.
 */
export function replyDelayRangeOf(raw: unknown): { min: number; max: number } | null {
  const value = engagementField(raw, 'replyDelayMinutes');
  if (!value || typeof value !== 'object') return null;
  const { min, max } = value as { min?: unknown; max?: unknown };
  const whole = (n: unknown, low: number, high: number): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= low && n <= high;
  return whole(min, 0, 60) && whole(max, 1, 120) && min <= max ? { min, max } : null;
}

/**
 * A delay drawn from the range, in seconds: anywhere between `min` and `max` minutes, to the second, so replies don't
 * land on round minutes. `random`: a number in [0, 1), `Math.random` unless a test passes its own.
 */
export function drawReplyDelaySeconds(range: { min: number; max: number }, random: () => number = Math.random): number {
  const low = range.min * 60;
  const high = range.max * 60;
  return low + Math.floor(random() * (high - low + 1));
}

/** A store's reminder setting (stage 7), with the hours filled in. */
export interface FollowUpSetting {
  afterHours: number;
  from: string;
  to: string;
}

/**
 * `engagement.followUp` read straight from a stored config, like `replyDelayRangeOf`: the 10-minute check reads every
 * agency store's. Null when it isn't set or isn't valid: no reminders. The hours default to 10:00–20:00.
 */
export function followUpOf(raw: unknown): FollowUpSetting | null {
  const value = engagementField(raw, 'followUp');
  if (!value || typeof value !== 'object') return null;
  const { afterHours, from, to } = value as { afterHours?: unknown; from?: unknown; to?: unknown };
  if (typeof afterHours !== 'number' || !Number.isInteger(afterHours)) return null;
  if (afterHours < 1 || afterHours > FOLLOW_UP_MAX_AFTER_HOURS) return null;
  const time = (v: unknown, fallback: string): string | null =>
    v === undefined ? fallback : typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
  const start = time(from, FOLLOW_UP_FROM);
  const end = time(to, FOLLOW_UP_TO);
  if (!start || !end || !followUpHoursValid(start, end)) return null;
  return { afterHours, from: start, to: end };
}

/** The agent's pause after a manager's message, when the store sets none (stage 3b). */
export const DEFAULT_MANAGER_PAUSE_HOURS = 6;

/**
 * `engagement.managerPauseHours` (an integer 1–168) read straight from a stored config, like `replyDelayOf`: a manager's
 * reply must pause the agent even when the config is broken elsewhere. The default when it isn't set or isn't valid.
 */
export function managerPauseHoursOf(raw: unknown): number {
  const value = engagementField(raw, 'managerPauseHours');
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 168 ? value : DEFAULT_MANAGER_PAUSE_HOURS;
}

/**
 * `style.announceAi` read straight from a stored config, like `replyDelayOf`: the runner decides on the welcome line
 * without parsing the rest. Only an explicit `false` turns it off, so a store that never set it keeps announcing.
 */
export function announcesAi(raw: unknown): boolean {
  return section(raw, 'style')?.announceAi !== false;
}

function engagementField(raw: unknown, key: string): unknown {
  return section(raw, 'engagement')?.[key];
}

function section(raw: unknown, key: string): Record<string, unknown> | undefined {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[key] : undefined;
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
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
