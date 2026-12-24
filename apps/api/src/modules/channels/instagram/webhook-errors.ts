import { HttpException } from '@nestjs/common';

/** Postgres error classes the same message would raise again: bad data (22), a broken constraint (23), a wrong query (42). */
const PERMANENT_SQLSTATE = /^(22|23|42)/;

/**
 * The same delivery would fail the same way again, so Meta mustn't resend it: a webhook that keeps failing gets the
 * app's subscription switched off, and with it every store's messages. Anything else (the database away or
 * restarting, a timeout) is worth a resend.
 */
export function isPermanent(err: unknown): boolean {
  if (err instanceof TypeError || err instanceof RangeError || err instanceof SyntaxError || err instanceof HttpException) return true;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) && PERMANENT_SQLSTATE.test(code);
}
