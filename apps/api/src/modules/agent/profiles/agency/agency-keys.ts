import { RESERVED_ANSWER_KEYS } from './agency-brief';

/**
 * Keys for what the owner adds in the admin, who never types one: a service, a question or a link sent without a
 * key gets one made from its name, transliterated («Ведення TikTok» → `vedennia_tiktok`), unique in its list. A key
 * once given never changes, since briefs store service and question keys; so only a missing key is filled in. A new
 * question never gets a reserved answer key (`city`, `portfolio`, `details`).
 */

const LATIN: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch',
  ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia', ы: 'y', э: 'e', ё: 'io', ъ: '', "'": '', '’': '', 'ʼ': '',
};

/** The schema's limit (`KEY` in agency-config.ts: a letter, then 1–31 of a-z, 0-9, _). */
const MAX_KEY = 32;

function fit(base: string, suffix = ''): string {
  return `${base.slice(0, MAX_KEY - suffix.length).replace(/_+$/, '')}${suffix}`;
}

/** A key from a name, not in `taken`: latin, lowercase, words joined by _, `fallback` when the name has no letters. */
export function keyFrom(name: string, taken: ReadonlySet<string>, fallback: string): string {
  const latin = [...name.trim().toLowerCase()].map((ch) => LATIN[ch] ?? ch).join('');
  let base = latin.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(base)) base = base ? `${fallback}_${base}` : fallback;
  if (base.length < 2) base = `${base}_1`;
  let key = fit(base);
  for (let n = 2; taken.has(key); n++) key = fit(base, `_${n}`);
  return key;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const hasKey = (item: Record<string, unknown>) => typeof item.key === 'string' && item.key.trim().length > 0;

function filled(raw: Record<string, unknown>, list: string, nameField: string, fallback: string, reserved: readonly string[] = []) {
  const items = raw[list];
  if (!Array.isArray(items)) return {};
  const taken = new Set<string>(reserved);
  for (const item of items) if (isRecord(item) && hasKey(item)) taken.add(String(item.key).trim());
  return {
    [list]: items.map((item) => {
      if (!isRecord(item) || hasKey(item)) return item;
      const key = keyFrom(typeof item[nameField] === 'string' ? (item[nameField] as string) : '', taken, fallback);
      taken.add(key);
      return { ...item, key };
    }),
  };
}

/**
 * `flow_config.agency` as the admin sends it, with keys filled in where they are missing. Anything that isn't the
 * expected shape is passed on unchanged, for `parseAgencyConfig` to report.
 */
export function withGeneratedKeys(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  return {
    ...raw,
    ...filled(raw, 'services', 'title', 'service'),
    ...filled(raw, 'qualification', 'label', 'question', RESERVED_ANSWER_KEYS),
    ...filled(raw, 'links', 'title', 'link'),
  };
}
