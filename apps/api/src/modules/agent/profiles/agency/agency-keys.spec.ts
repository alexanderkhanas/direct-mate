import { DEMO_AGENCY_CONFIG } from '../../../../scripts/seed/knowledge/demo-agency';
import { parseAgencyConfig } from './agency-config';
import { keyFrom, withGeneratedKeys } from './agency-keys';

const KEY = /^[a-z][a-z0-9_]{1,31}$/;
const none = new Set<string>();

describe('keyFrom', () => {
  it('transliterates a Ukrainian name into a key', () => {
    expect(keyFrom('Ведення TikTok', none, 'service')).toBe('vedennia_tiktok');
    expect(keyFrom('Консультація зі стратегії', none, 'service')).toBe('konsultatsiia_zi_stratehii');
    expect(keyFrom('Щоденні сторіз', none, 'service')).toBe('shchodenni_storiz');
    expect(keyFrom("Зйомка «ONE DAY» — п'ять годин", none, 'service')).toBe('ziomka_one_day_piat_hodyn');
  });

  it('falls back when the name has no letters, and pads a one-letter key', () => {
    expect(keyFrom('2024', none, 'service')).toBe('service_2024');
    expect(keyFrom('', none, 'link')).toBe('link');
    expect(keyFrom('!!!', none, 'question')).toBe('question');
    expect(keyFrom('A', none, 'service')).toBe('a_1');
  });

  it('keeps every key within the schema, also when it has to add a suffix', () => {
    const long = 'Дуже довга назва послуги для перевірки обмеження довжини ключа';
    const first = keyFrom(long, none, 'service');
    const second = keyFrom(long, new Set([first]), 'service');
    expect(first).toMatch(KEY);
    expect(second).toMatch(KEY);
    expect(second.endsWith('_2')).toBe(true);
    expect(keyFrom('Ведення TikTok', new Set(['vedennia_tiktok', 'vedennia_tiktok_2']), 'service')).toBe('vedennia_tiktok_3');
  });
});

describe('withGeneratedKeys', () => {
  it('fills only the missing keys, unique in their list, and never changes a key already given', () => {
    const raw = {
      services: [
        { key: 'tiktok', title: 'Ведення TikTok' },
        { title: 'Ведення TikTok' },
        { key: '  ', title: 'Зйомка за день' },
      ],
      qualification: [{ key: 'city', label: 'Місто зйомки' }, { label: 'City' }, { label: 'Бюджет' }],
      links: [{ title: 'Кейси', url: 'https://example.com/cases' }],
      style: { questionsPerMessage: 2 },
    };
    type Keyed = Record<'services' | 'qualification' | 'links', Array<{ key: string }>> & { style: unknown };
    const out = withGeneratedKeys(raw) as Keyed;
    expect(out.services.map((s) => s.key)).toEqual(['tiktok', 'vedennia_tiktok', 'ziomka_za_den']);
    // An existing question may keep a reserved key; a new one never gets one.
    expect(out.qualification.map((q) => q.key)).toEqual(['city', 'city_2', 'biudzhet']);
    expect(out.links.map((l) => l.key)).toEqual(['keisy']);
    expect(out.style).toEqual({ questionsPerMessage: 2 });
    expect(raw.services[1]).not.toHaveProperty('key');
  });

  it('leaves a value of the wrong shape for the parser to report', () => {
    expect(withGeneratedKeys(null)).toBeNull();
    expect(withGeneratedKeys('agency')).toBe('agency');
    expect(withGeneratedKeys({ services: 'none' })).toEqual({ services: 'none' });
  });

  it('turns the demo config without its keys back into a valid config', () => {
    const raw = structuredClone(DEMO_AGENCY_CONFIG) as unknown as Record<string, Array<Record<string, unknown>>>;
    for (const list of ['services', 'qualification', 'links']) for (const item of raw[list]) delete item.key;
    const parsed = parseAgencyConfig(withGeneratedKeys(raw));
    if (!parsed.ok) throw new Error(parsed.errors.join('; '));
    expect(parsed.config.services.map((s) => s.key)).toContain('vedennia_tiktok');
    expect(parsed.config.qualification.map((q) => q.key)).toContain('nisha_i_storinka');
  });
});
