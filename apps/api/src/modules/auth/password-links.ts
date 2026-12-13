import { returnedRows } from '../../common/db';
import { randomToken, tokenHash } from '../mcp/oauth/pkce';

/**
 * `setup`: an operator's link (`npm run password-link`), which switches the account on. `reset`: emailed on request
 * («Забули пароль?»), for an active account only, never switching one on.
 */
export type PasswordLinkPurpose = 'setup' | 'reset';

/** How long a link works unless the operator asks otherwise, and the most it may. */
export const PASSWORD_LINK_DEFAULT_HOURS = 48;
export const PASSWORD_LINK_MAX_HOURS = 168;

interface Queryable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** The account a link is for, as the command line reports it before printing the link. */
export interface PasswordLinkTarget {
  id: string;
  email: string;
  role: string;
  isActive: boolean;
}

/**
 * A new link for the user with this email: the token is returned once and kept only as a sha256. The page is
 * `${adminBase}/set-password#t=…`: the token after `#` never reaches a server log. Null: no such user.
 */
export async function issuePasswordLink(
  db: Queryable,
  email: string,
  hours: number,
  adminBase: string,
): Promise<{ url: string; user: PasswordLinkTarget } | null> {
  const [user] = (await db.query(
    `SELECT id, email, role, is_active AS "isActive" FROM users WHERE lower(email) = lower($1)`,
    [email.trim()],
  )) as PasswordLinkTarget[];
  if (!user) return null;
  return { url: await createPasswordLink(db, user.id, 'setup', hours, adminBase), user };
}

/** A new link for this user, the page's address returned once; the token is kept only as a sha256. */
export async function createPasswordLink(
  db: Queryable,
  userId: string,
  purpose: PasswordLinkPurpose,
  hours: number,
  adminBase: string,
): Promise<string> {
  const token = randomToken();
  await db.query(
    `INSERT INTO password_links (token_hash, user_id, purpose, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4))`,
    [tokenHash(token), userId, purpose, hours],
  );
  return `${adminBase.replace(/\/$/, '')}/set-password#t=${token}`;
}

/** Reset emails sent to this user in the last hour (each one is a `reset` link). */
export async function resetsInLastHour(db: Queryable, userId: string): Promise<number> {
  const [row] = (await db.query(
    `SELECT count(*)::int AS n FROM password_links
      WHERE user_id = $1 AND purpose = 'reset' AND created_at > now() - interval '1 hour'`,
    [userId],
  )) as Array<{ n: number }>;
  return row?.n ?? 0;
}

/** The email a link is for, without using it; null when it was used, has expired, or never existed. */
export async function passwordLinkEmail(db: Queryable, token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || !token) return null;
  const [row] = (await db.query(
    `SELECT u.email FROM password_links l JOIN users u ON u.id = l.user_id
      WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now() AND (l.purpose = 'setup' OR u.is_active)`,
    [tokenHash(token)],
  )) as Array<{ email: string }>;
  return row?.email ?? null;
}

/**
 * Use a link: claimed in one UPDATE, so only one request can, then the user's password set and the account unlocked,
 * and the user's other open links closed. An operator's link (`setup`) also switches the account on; an emailed one
 * (`reset`) works only while the account is on. Returns the user, or null when the link can't be used. Call inside a
 * transaction, and roll it back on null: a reset for an account switched off since stays unused.
 */
export async function usePasswordLink(
  db: Queryable,
  token: unknown,
  passwordHash: string,
): Promise<{ id: string; email: string } | null> {
  if (typeof token !== 'string' || !token) return null;
  const [link] = returnedRows<{ user_id: string; purpose: PasswordLinkPurpose }>(
    await db.query(
      `UPDATE password_links SET used_at = now()
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
        RETURNING user_id, purpose`,
      [tokenHash(token)],
    ),
  );
  if (!link) return null;
  const [user] = returnedRows<{ id: string; email: string }>(
    await db.query(
      `UPDATE users SET password_hash = $2, is_active = (is_active OR $3 = 'setup'), failed_logins = 0, locked_until = NULL,
              updated_at = now()
        WHERE id = $1 AND (is_active OR $3 = 'setup')
        RETURNING id, email`,
      [link.user_id, passwordHash, link.purpose],
    ),
  );
  if (!user) return null;
  await db.query(`UPDATE password_links SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [user.id]);
  return user;
}
