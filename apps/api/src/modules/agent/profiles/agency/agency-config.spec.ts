import { DEMO_AGENCY_CONFIG } from '../../../../scripts/seed/knowledge/demo-agency';
import {
  agencyConfigState,
  announcesAi,
  campaignCodesIn,
  configTexts,
  findService,
  followUpOf,
  isReadyService,
  drawReplyDelaySeconds,
  managerPauseHoursOf,
  parseAgencyConfig,
  readyConfig,
  replyDelayOf,
  replyDelayRangeOf,
  SERVICES_MAX,
  type AgencyConfig,
} from './agency-config';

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
    expect(config.style).toEqual({ questionsPerMessage: 2, announceAi: true });
  });

  it('is invalid when missing, and names each broken field', () => {
    expect(parseAgencyConfig(null)).toEqual({
      ok: false,
      errors: ['flow_config.agency is missing'],
      issues: [{ path: '', code: 'missing', message: 'flow_config.agency is missing' }],
    });
    const config = copy();
    config.services[1].title = '  ';
    config.links[0].url = 'http://example.com/plain';
    const errors = errorsOf(config);
    expect(errors.some((e) => e.startsWith('services.1.title:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('links.0.url:'))).toBe(true);
  });

  it("takes job seekers without a form, but a form link that is there must be an https link", () => {
    const noForm = copy();
    delete noForm.hiring.formUrl;
    const parsed = parseAgencyConfig(noForm);
    expect(parsed.ok && parsed.config.hiring).toEqual({ reply: DEMO_AGENCY_CONFIG.hiring.reply });
    for (const formUrl of ['', 'http://example.com/form']) {
      const config = copy();
      config.hiring.formUrl = formUrl;
      expect(errorsOf(config).some((e) => e.startsWith('hiring.formUrl:'))).toBe(true);
    }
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

  it('gives the admin each problem with its field path, code and limit', () => {
    const config = copy();
    config.services[0].title = '  ';
    config.services[1].prices = 'x'.repeat(801);
    config.links[0].url = 'http://example.com/plain';
    config.cities = [];
    config.servises = [];
    const result = parseAgencyConfig(config);
    if (result.ok) throw new Error('expected the config to be refused');
    const at = (path: string) => result.issues.find((i) => i.path === path);
    expect(at('services.0.title')).toMatchObject({ code: 'too_small', minimum: 1, origin: 'string' });
    expect(at('services.1.prices')).toMatchObject({ code: 'too_big', maximum: 800, origin: 'string' });
    expect(at('links.0.url')).toMatchObject({ code: 'invalid_format', message: 'an https:// link' });
    expect(at('cities')).toMatchObject({ code: 'too_small', minimum: 1, origin: 'array' });
    expect(at('')).toMatchObject({ code: 'unrecognized_keys', keys: ['servises'] });
  });

  it('reports a duplicate on the item that repeats it, and call hours that end before they start on call.to', () => {
    const config = copy();
    config.services[1].key = 'tiktok';
    config.services[2].aliases.push('ТікТок');
    config.campaigns.push({ keywords: ['старт'], instruction: 'Ще одна акція.' });
    config.call = { ...config.call, from: '18:00', to: '10:00' };
    const result = parseAgencyConfig(config);
    if (result.ok) throw new Error('expected the config to be refused');
    const paths = result.issues.map((i) => i.path);
    expect(result.issues.find((i) => i.path === 'services.1.key')).toMatchObject({ code: 'custom', params: { duplicate: 'tiktok' } });
    expect(paths).toContain(`services.2.aliases.${config.services[2].aliases.length - 1}`);
    expect(paths).toContain('campaigns.1.keywords.0');
    expect(paths).toContain('call.to');
  });

  it('ties a question to services by key, and refuses a service the config does not have', () => {
    const config = copy();
    const budget = config.qualification.findIndex((q: { key: string }) => q.key === 'budget');
    config.qualification[budget].services = ['tiktok', 'instagram'];
    expect(errorsOf(config)).toEqual([]);

    config.qualification[budget].services = ['tiktok', 'websites'];
    const result = parseAgencyConfig(config);
    if (result.ok) throw new Error('expected the config to be refused');
    expect(result.issues).toContainEqual(
      expect.objectContaining({ path: `qualification.${budget}.services.1`, code: 'custom', params: { unknownService: 'websites' } }),
    );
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

  it(`takes up to ${SERVICES_MAX} services`, () => {
    const config = copy();
    const extra = (n: number) => ({ key: `extra_${n}`, title: `Послуга ${n}`, prices: 'від 1 000 грн', summary: 'Що це.' });
    for (let n = config.services.length; n < SERVICES_MAX; n++) config.services.push(extra(n));
    expect(config.services).toHaveLength(SERVICES_MAX);
    expect(errorsOf(config)).toEqual([]);

    config.services.push(extra(SERVICES_MAX));
    expect(errorsOf(config).some((e) => e.startsWith('services'))).toBe(true);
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

  it("takes a service's prices as the agency writes them, a price with no amount too", () => {
    const config = copy();
    config.services[3].prices = 'Рахуємо після брифу';
    expect(errorsOf(config)).toEqual([]);
    config.services[3].prices = [{ amount: 2500, currency: 'UAH' }];
    expect(errorsOf(config).some((e) => e.startsWith('services.3.prices:'))).toBe(true);
    config.services[3].prices = 'від 2 500 грн';
    config.services[3].packages = [];
    expect(errorsOf(config).some((e) => e.includes('packages'))).toBe(true);
  });

  it('saves a service without its prices or summary, as a draft', () => {
    const config = copy();
    config.services[3].prices = '  ';
    delete config.services[4].summary;
    delete config.services[5].prices;
    const result = parseAgencyConfig(config);
    if (!result.ok) throw new Error(result.errors.join('; '));
    expect(result.config.services[3].prices).toBe('');
    expect(result.config.services[4].summary).toBe('');
    expect(result.config.services.map(isReadyService)).toEqual([true, true, true, false, false, false]);
  });

  it("counts the services' prices among the agency's own texts", () => {
    const texts = configTexts(demo());
    expect(texts).toContain('від 16 000 грн на місяць');
    expect(texts.some((t) => t.includes('Пакет «Ріст»: 26 000 грн на місяць'))).toBe(true);
  });

  it('spots a campaign code word only as a whole word', () => {
    const config = demo();
    expect(campaignCodesIn('Привіт, СТАРТ', config)).toEqual(['СТАРТ']);
    expect(campaignCodesIn('старт', config)).toEqual(['СТАРТ']);
    expect(campaignCodesIn('стартап у нас', config)).toEqual([]);
  });
});

describe('the pause after a manager writes (engagement.managerPauseHours, stage 3b)', () => {
  const withPause = (managerPauseHours: unknown) => {
    const config = copy();
    config.engagement = { neverAnswer: [], managerPauseHours };
    return config;
  };

  it('accepts whole hours from 1 to 168, and leaves it out by default', () => {
    expect(errorsOf(withPause(1))).toEqual([]);
    expect(errorsOf(withPause(168))).toEqual([]);
    for (const bad of [0, 169, 2.5, '6']) {
      expect(errorsOf(withPause(bad)).some((e) => e.startsWith('engagement.managerPauseHours'))).toBe(true);
    }
    expect(demo().engagement?.managerPauseHours).toBeUndefined();
  });

  it('is read straight from a stored config, 6 hours when unset, invalid or the config is broken', () => {
    expect(managerPauseHoursOf(withPause(12))).toBe(12);
    expect(managerPauseHoursOf(withPause(0))).toBe(6);
    expect(managerPauseHoursOf(withPause('12'))).toBe(6);
    expect(managerPauseHoursOf({ services: 'broken', engagement: { managerPauseHours: 3 } })).toBe(3);
    expect(managerPauseHoursOf(null)).toBe(6);
    expect(managerPauseHoursOf(copy())).toBe(6);
  });

  it('leaves the reply delay reading as it was', () => {
    expect(replyDelayOf({ engagement: { replyDelaySeconds: 45 } })).toBe(45);
    expect(replyDelayOf({ engagement: { replyDelaySeconds: 4 } })).toBeNull();
    expect(replyDelayOf(null)).toBeNull();
  });
});

describe('engagement.replyDelayMinutes (stage 6)', () => {
  const withRange = (range: unknown) => {
    const config = copy();
    config.engagement = { ...(config.engagement as object), replyDelayMinutes: range };
    return config;
  };

  it('accepts whole minutes, min 0–60 and max 1–120 with min not above max, and leaves it out by default', () => {
    expect(errorsOf(withRange({ min: 2, max: 15 }))).toEqual([]);
    expect(errorsOf(withRange({ min: 0, max: 1 }))).toEqual([]);
    expect(errorsOf(withRange({ min: 5, max: 5 }))).toEqual([]);
    for (const bad of [{ min: -1, max: 5 }, { min: 61, max: 90 }, { min: 2, max: 121 }, { min: 2.5, max: 15 }, { min: 2 }, { min: 2, max: 15, unit: 'h' }]) {
      expect(errorsOf(withRange(bad)).some((e) => e.startsWith('engagement.replyDelayMinutes'))).toBe(true);
    }
    expect(errorsOf(withRange({ min: 20, max: 5 }))).toEqual(['engagement.replyDelayMinutes.max: replyDelayMinutes.min must not be above max']);
    expect(demo().engagement?.replyDelayMinutes).toBeUndefined();
  });

  it('is read straight from a stored config: null when unset, invalid or out of order, even with the rest broken', () => {
    expect(replyDelayRangeOf(withRange({ min: 2, max: 15 }))).toEqual({ min: 2, max: 15 });
    expect(replyDelayRangeOf({ services: 'broken', engagement: { replyDelayMinutes: { min: 0, max: 3 } } })).toEqual({ min: 0, max: 3 });
    for (const bad of [{ min: 20, max: 5 }, { min: '2', max: 15 }, { min: 2, max: 500 }, { max: 15 }, 'soon', null]) {
      expect(replyDelayRangeOf(withRange(bad))).toBeNull();
    }
    expect(replyDelayRangeOf(null)).toBeNull();
    expect(replyDelayRangeOf(copy())).toBeNull();
  });

  it('draws a delay anywhere in the range, to the second, both ends included', () => {
    expect(drawReplyDelaySeconds({ min: 2, max: 15 }, () => 0)).toBe(120);
    expect(drawReplyDelaySeconds({ min: 2, max: 15 }, () => 0.999999)).toBe(900);
    expect(drawReplyDelaySeconds({ min: 2, max: 15 }, () => 0.5)).toBe(510);
    expect(drawReplyDelaySeconds({ min: 5, max: 5 }, () => 0.7)).toBe(300);
    for (let i = 0; i < 50; i++) {
      const drawn = drawReplyDelaySeconds({ min: 0, max: 1 });
      expect(drawn).toBeGreaterThanOrEqual(0);
      expect(drawn).toBeLessThanOrEqual(60);
    }
  });
});

describe('engagement.followUp: a reminder to a quiet lead (stage 7)', () => {
  const withFollowUp = (followUp: unknown) => {
    const config = copy();
    config.engagement = { ...(config.engagement as object), followUp };
    return config;
  };

  it('accepts 1–20 whole hours and optional reminder hours at least an hour apart, and is off by default', () => {
    expect(errorsOf(withFollowUp({ afterHours: 4 }))).toEqual([]);
    expect(errorsOf(withFollowUp({ afterHours: 1, from: '09:30', to: '21:00' }))).toEqual([]);
    expect(errorsOf(withFollowUp({ afterHours: 20, from: '18:00' }))).toEqual([]);
    for (const bad of [{ afterHours: 0 }, { afterHours: 21 }, { afterHours: 2.5 }, {}, { afterHours: 4, from: '9:00' }, { afterHours: 4, to: '24:00' }, { afterHours: 4, every: 'day' }]) {
      expect(errorsOf(withFollowUp(bad)).some((e) => e.startsWith('engagement.followUp'))).toBe(true);
    }
    for (const order of [{ afterHours: 4, from: '20:00', to: '10:00' }, { afterHours: 4, from: '10:00', to: '10:30' }, { afterHours: 4, from: '19:30' }]) {
      expect(errorsOf(withFollowUp(order))).toEqual(['engagement.followUp.to: followUp.from must be at least an hour before followUp.to']);
    }
    expect(demo().engagement?.followUp).toBeUndefined();
  });

  it('is read straight from a stored config with the hours filled in: null when unset or invalid, even with the rest broken', () => {
    expect(followUpOf(withFollowUp({ afterHours: 4 }))).toEqual({ afterHours: 4, from: '10:00', to: '20:00' });
    expect(followUpOf(withFollowUp({ afterHours: 2, from: '09:00', to: '18:00' }))).toEqual({ afterHours: 2, from: '09:00', to: '18:00' });
    expect(followUpOf({ services: 'broken', engagement: { followUp: { afterHours: 3 } } })).toEqual({ afterHours: 3, from: '10:00', to: '20:00' });
    for (const bad of [{ afterHours: 0 }, { afterHours: '4' }, { afterHours: 4, from: '20:00', to: '10:00' }, { afterHours: 4, from: 'morning' }, 'soon', null]) {
      expect(followUpOf(withFollowUp(bad))).toBeNull();
    }
    expect(followUpOf(null)).toBeNull();
    expect(followUpOf(copy())).toBeNull();
  });
});

describe('style.announceAi (3d)', () => {
  const withAnnounce = (value: unknown) => {
    const raw = copy();
    raw.style = { ...(raw.style ?? {}), announceAi: value };
    return raw;
  };

  it('is a boolean, on unless the store turns it off', () => {
    expect(errorsOf(withAnnounce(false))).toEqual([]);
    expect(errorsOf(withAnnounce('no')).some((e) => e.startsWith('style.announceAi'))).toBe(true);
    const off = parseAgencyConfig(withAnnounce(false));
    expect(off.ok && off.config.style.announceAi).toBe(false);
    const { style, ...noStyle } = copy();
    void style;
    const unset = parseAgencyConfig(noStyle);
    expect(unset.ok && unset.config.style).toEqual({ questionsPerMessage: 2, announceAi: true });
  });

  it('is read straight from a stored config: only an explicit false turns it off', () => {
    expect(announcesAi(withAnnounce(false))).toBe(false);
    expect(announcesAi({ services: 'broken', style: { announceAi: false } })).toBe(false);
    expect(announcesAi(withAnnounce(true))).toBe(true);
    expect(announcesAi(withAnnounce('false'))).toBe(true);
    expect(announcesAi(copy())).toBe(true);
    expect(announcesAi(null)).toBe(true);
  });
});

describe('draft services (no prices or summary)', () => {
  const withDrafts = (...indexes: number[]): AgencyConfig => {
    const config = demo();
    for (const i of indexes) config.services[i] = { ...config.services[i], prices: '' };
    return config;
  };

  it('leaves the config as it is when every service is ready', () => {
    const config = demo();
    expect(readyConfig(config)).toBe(config);
  });

  it('shows the agent only the ready services, and the questions still tied to one', () => {
    const config = withDrafts(0, 1);
    config.qualification = [
      { key: 'goal', label: 'Ціль', ask: 'Яка ціль?', required: true },
      { key: 'accounts', label: 'Акаунти', ask: 'Які акаунти?', required: false, services: ['tiktok', 'instagram'] },
      { key: 'location', label: 'Локація', ask: 'Де знімаємо?', required: false, services: ['tiktok', 'shoot_day'] },
    ];
    const view = readyConfig(config);
    expect(view.services.map((s) => s.key)).toEqual(['shoot_day', 'consultation', 'strategy', 'brand_video']);
    expect(view.qualification.map((q) => [q.key, q.services])).toEqual([
      ['goal', undefined],
      ['location', ['shoot_day']],
    ]);
    expect(findService(view, 'tiktok')).toBeNull();
    // A draft's prices are no price the agent may quote.
    expect(configTexts(view).some((t) => t.includes('Пакет «Ріст»'))).toBe(false);
    // The config itself is untouched.
    expect(config.services).toHaveLength(6);
  });

  it('tells a config whose services are all drafts from a valid one', () => {
    expect(agencyConfigState(null)).toBe('missing');
    expect(agencyConfigState({ services: [] })).toBe('invalid');
    expect(agencyConfigState(DEMO_AGENCY_CONFIG)).toBe('valid');
    const raw = copy();
    for (const s of raw.services) s.summary = '';
    expect(agencyConfigState(raw)).toBe('drafts');
    raw.services[2].summary = 'Знімальний день.';
    expect(agencyConfigState(raw)).toBe('valid');
  });
});
