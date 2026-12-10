import { DEMO_AGENCY_CONFIG } from '../../scripts/seed/knowledge/demo-agency';
import { OnboardingReadiness } from './onboarding-readiness.service';

const ROW = { profile: 'shop', instagram: true, products: true, knowledge: true, telegram: false, agency: null as unknown };

function readiness(row: Partial<typeof ROW> | null) {
  const query = jest.fn(async (_sql: string, _params: unknown[]) => (row ? [{ ...ROW, ...row }] : []));
  return { service: new OnboardingReadiness({ query } as never), query };
}

describe('OnboardingReadiness', () => {
  it('checks a shop exactly as before: Instagram, a product in stock, the store notes', async () => {
    expect(await readiness({}).service.check('t1')).toEqual({ ready: true, missing: [] });
    expect(await readiness({ instagram: false, products: false, knowledge: false }).service.check('t1')).toEqual({
      ready: false,
      missing: ['instagram', 'products', 'knowledge'],
    });
    // A store without a config row is a shop.
    expect(await readiness({ profile: null as unknown as string, products: false }).service.check('t1')).toEqual({
      ready: false,
      missing: ['products'],
    });
  });

  it('checks an agency for Instagram, settings that parse and a Telegram chat, not products or notes', async () => {
    const ready = readiness({ profile: 'agency', products: false, knowledge: false, telegram: true, agency: DEMO_AGENCY_CONFIG });
    expect(await ready.service.check('t1')).toEqual({ ready: true, missing: [] });
    expect(ready.query.mock.calls[0][1]).toEqual(['t1']);

    expect(await readiness({ profile: 'agency', instagram: false, agency: { services: [] } }).service.check('t1')).toEqual({
      ready: false,
      missing: ['instagram', 'agency_config', 'telegram'],
    });
    expect(await readiness({ profile: 'agency', telegram: true, agency: null }).service.check('t1')).toEqual({
      ready: false,
      missing: ['agency_config'],
    });
    // Settings that parse but whose services are all drafts (no prices or summary): the agent would stay silent.
    const drafts = { ...DEMO_AGENCY_CONFIG, services: DEMO_AGENCY_CONFIG.services.map((s) => ({ ...s, summary: '' })) };
    expect(await readiness({ profile: 'agency', telegram: true, agency: drafts }).service.check('t1')).toEqual({
      ready: false,
      missing: ['agency_config'],
    });
  });

  it('takes the profile it is given over the stored one (a switch checks the new profile)', async () => {
    const shop = readiness({ profile: 'shop', telegram: false, agency: DEMO_AGENCY_CONFIG });
    expect(await shop.service.check('t1', 'agency')).toEqual({ ready: false, missing: ['telegram'] });
    const agency = readiness({ profile: 'agency', products: false });
    expect(await agency.service.check('t1', 'shop')).toEqual({ ready: false, missing: ['products'] });
  });
});
