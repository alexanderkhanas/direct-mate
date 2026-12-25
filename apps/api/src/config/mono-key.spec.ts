import configuration from './configuration';

describe('the Mono key', () => {
  const env = process.env;
  afterEach(() => (process.env = env));

  it('is the live one only in production', () => {
    process.env = { ...env, MONO_PLATA_API_KEY: 'live', MONO_PLATA_TEST_API_KEY: 'test', NODE_ENV: 'development' };
    expect(configuration().mono.apiKey).toBe('test');
    process.env = { ...process.env, NODE_ENV: 'production' };
    expect(configuration().mono.apiKey).toBe('live');
    process.env = { ...env, MONO_PLATA_API_KEY: 'live', MONO_PLATA_TEST_API_KEY: undefined, NODE_ENV: 'development' };
    expect(configuration().mono.apiKey).toBe('');
  });
});
