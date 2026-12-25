/**
 * Shows what Mono's subscription API really returns: its docs don't list the response fields.
 * Test key only (`MONO_PLATA_TEST_API_KEY`, from https://api.monobank.ua/): no money moves.
 *
 *   npm run mono:probe                          creates a daily test subscription, prints the checkout link
 *   npm run mono:probe -- --webhooks <origin>   the same, with webhooks to <origin>/api/subscriptions/webhook/…?ref=probe
 *                                               (production refuses them, the signature is the test key's, but nginx logs them)
 *   npm run mono:probe -- --id <subscriptionId> prints its status and payments
 *   npm run mono:probe -- --id <id> --cancel    cancels it, then prints the status
 *   npm run mono:probe -- --id <id> --remove    removes one nobody paid
 *
 * Card masks are the only thing about a card Mono returns; they are hidden here all the same.
 */
import 'dotenv/config';

const BASE = 'https://api.monobank.ua/api/merchant';
const HIDDEN = /pan|card|token|phone|email|name/i;

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function testKey(): string {
  const key = process.env.MONO_PLATA_TEST_API_KEY?.trim();
  if (process.env.NODE_ENV === 'production') throw new Error('Not in production');
  if (!key) throw new Error('MONO_PLATA_TEST_API_KEY is missing in apps/api/.env (get it at https://api.monobank.ua/)');
  if (key === process.env.MONO_PLATA_API_KEY?.trim()) throw new Error('MONO_PLATA_TEST_API_KEY is the live key: refused');
  return key;
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'X-Token': testKey(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // an empty answer, or not JSON
  }
  console.log(`\n${method} ${path.replace(/\?.*/, '')} → ${res.status}`);
  console.log(JSON.stringify(parsed, (key, value) => (HIDDEN.test(key) && typeof value === 'string' ? '…' : value), 2));
  return parsed;
}

async function show(id: string): Promise<void> {
  const from = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  await call('GET', `/subscription/status?subscriptionId=${encodeURIComponent(id)}`);
  await call('GET', `/subscription/payments?subscriptionId=${encodeURIComponent(id)}&dateFrom=${encodeURIComponent(from)}`);
}

async function main(): Promise<void> {
  const id = option('id');
  if (!id) {
    const origin = option('webhooks');
    const hook = (kind: string) => `${origin}/api/subscriptions/webhook/${kind}?ref=probe`;
    const made = (await call('POST', '/subscription/create', {
      amount: 100,
      ccy: 980,
      interval: '1d',
      redirectUrl: 'http://localhost:5173/settings',
      validity: 86400,
      ...(origin ? { webHookUrls: { chargeUrl: hook('charge'), statusUrl: hook('status') } } : {}),
    })) as { subscriptionId?: string };
    if (made?.subscriptionId) await show(made.subscriptionId);
    return;
  }
  if (args.includes('--cancel')) await call('POST', '/subscription/edit', { subscriptionId: id, action: 'cancel' });
  if (args.includes('--remove')) await call('POST', '/subscription/remove', { subscriptionId: id });
  await show(id);
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
