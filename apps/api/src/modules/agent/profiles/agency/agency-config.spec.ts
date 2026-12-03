import { DEMO_AGENCY_CONFIG } from '../../../../scripts/seed/knowledge/demo-agency';
import { campaignCodesIn, configAmounts, findService, formatPrice, parseAgencyConfig, type AgencyConfig } from './agency-config';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const copy = (): any => structuredClone(DEMO_AGENCY_CONFIG);
const errorsOf = (raw: unknown) => {
  const result = parseAgencyConfig(raw);
  return result.ok ? [] : result.errors;
};
const demo = (): AgencyConfig => {
  const result = parseAgencyConfig(DEMO_AGENCY_CONFIG);
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.config;
};

describe('parseAgencyConfig', () => {
  it('accepts the demo agency, with the style defaults filled in', () => {
    const config = demo();
    expect(config.services.map((s) => s.key)).toEqual(['tiktok', 'instagram', 'shoot_day', 'consultation', 'strategy', 'brand_video']);
    expect(config.style).toEqual({ questionsPerMessage: 2 });
  });

  it('is invalid when missing, and names each broken field', () => {
    expect(parseAgencyConfig(null)).toEqual({ ok: false, errors: ['flow_config.agency is missing'] });
    const config = copy();
    config.services[1].prices[0].currency = 'EUR';
    config.links[0].url = 'http://example.com/plain';
    const errors = errorsOf(config);
    expect(errors.some((e) => e.startsWith('services.1.prices.0.currency:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('links.0.url:'))).toBe(true);
  });

  it('rejects a key it does not know instead of ignoring it', () => {
    const config = copy();
    config.servises = [];
    config.services[0].discount = 10;
    expect(errorsOf(config).length).toBeGreaterThanOrEqual(2);
  });

  it('rejects a key used twice, a name two services share, and a code word in two campaigns', () => {
    const config = copy();
    config.services[1].key = 'tiktok';
    config.services[2].aliases.push('ТікТок');
    config.campaigns.push({ keywords: ['старт'], instruction: 'Ще одна акція.' });
    const errors = errorsOf(config);
    expect(errors.some((e) => e.includes('Service key «tiktok» appears twice'))).toBe(true);
    expect(errors.some((e) => e.includes('appears twice') && e.toLowerCase().includes('тікток'))).toBe(true);
    expect(errors.some((e) => e.includes('Campaign code word'))).toBe(true);
  });

  it('takes 1 to 6 questions per message', () => {
    for (const n of [1, 6]) {
      const config = copy();
      config.style = { questionsPerMessage: n };
      expect(errorsOf(config)).toEqual([]);
    }
    for (const n of [0, 7, 2.5]) {
      const config = copy();
      config.style = { questionsPerMessage: n };
      expect(errorsOf(config).some((e) => e.startsWith('style.questionsPerMessage'))).toBe(true);
    }
  });

  it('lets a store allow a banned phrase, never a russism', () => {
    const allowed = copy();
    allowed.style = { allowRules: ['thanks_for_contacting'] };
    expect(errorsOf(allowed)).toEqual([]);
    const russism = copy();
    russism.style = { allowRules: ['vybachaius'] };
    expect(errorsOf(russism).some((e) => e.startsWith('style.allowRules'))).toBe(true);
  });
});

describe('agency config helpers', () => {
  it('finds a service by its key, title or another name, ignoring case', () => {
    const config = demo();
    expect(findService(config, 'tiktok')?.key).toBe('tiktok');
    expect(findService(config, 'Ведення Instagram')?.key).toBe('instagram');
    expect(findService(config, 'РІЛСИ')?.key).toBe('instagram');
    expect(findService(config, 'сайт')).toBeNull();
  });

  it('writes prices the way the agency states them', () => {
    expect(formatPrice({ amount: 18000, currency: 'UAH', from: true, unit: 'на місяць' })).toBe('від 18 000 грн на місяць');
    expect(formatPrice({ amount: 2500, currency: 'UAH', unit: 'за 60 хв' })).toBe('2 500 грн за 60 хв');
    expect(formatPrice({ amount: 800, currency: 'USD', from: true })).toBe('від $800');
  });

  it('lists every configured amount, packages included', () => {
    expect(configAmounts(demo())).toEqual(expect.arrayContaining([18000, 26000, 16000, 9000, 2500, 12000, 800]));
  });

  it('spots a campaign code word only as a whole word', () => {
    const config = demo();
    expect(campaignCodesIn('Привіт, СТАРТ', config)).toEqual(['СТАРТ']);
    expect(campaignCodesIn('старт', config)).toEqual(['СТАРТ']);
    expect(campaignCodesIn('стартап у нас', config)).toEqual([]);
  });
});
