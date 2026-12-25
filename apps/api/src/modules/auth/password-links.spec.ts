import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { tokenHash } from '../mcp/oauth/pkce';
import { issuePasswordLink, passwordLinkEmail, usePasswordLink } from './password-links';
import { MAX_RESETS_PER_HOUR, resetEmail } from './password-reset-text';

/** A fake database: each query is recorded, and answered by the first matching prefix. */
function fakeDb(answers: Array<[string, unknown]> = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: s, params });
      return answers.find(([prefix]) => s.startsWith(prefix))?.[1] ?? [];
    }),
  };
  return { db, queries };
}

const USER = { id: 'u1', email: 'taptap.ag@gmail.com', role: 'owner', isActive: false };

describe('issuePasswordLink', () => {
  it('keeps only the hash and puts the token after # in the page address', async () => {
    const { db, queries } = fakeDb([['SELECT id, email, role', [USER]]]);
    const issued = await issuePasswordLink(db, ' TapTap.ag@gmail.com ', 48, 'https://platform.directmate.app/');
    expect(issued?.user).toEqual(USER);
    const token = issued!.url.split('#t=')[1];
    expect(issued!.url).toBe(`https://platform.directmate.app/set-password#t=${token}`);
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(queries[0].params).toEqual(['TapTap.ag@gmail.com']);
    expect(queries[0].sql).toContain('lower(email) = lower($1)');
    expect(queries[1].params).toEqual([tokenHash(token), 'u1', 'setup', 48]);
    expect(JSON.stringify(queries)).not.toContain(token);
  });

  it('issues nothing for an email no user has', async () => {
    const { db, queries } = fakeDb();
    expect(await issuePasswordLink(db, 'nobody@example.com', 48, 'https://x')).toBeNull();
    expect(queries).toHaveLength(1);
  });
});

describe('passwordLinkEmail', () => {
  it("names the link's account while it is unused and unexpired, by the token's hash", async () => {
    const { db, queries } = fakeDb([['SELECT u.email', [{ email: USER.email }]]]);
    expect(await passwordLinkEmail(db, 'a-token-of-some-length')).toBe(USER.email);
    expect(queries[0].params).toEqual([tokenHash('a-token-of-some-length')]);
    expect(queries[0].sql).toContain('l.used_at IS NULL AND l.expires_at > now()');
    // An emailed reset names nobody once the account is switched off.
    expect(queries[0].sql).toContain("(l.purpose = 'setup' OR u.is_active)");
    expect(await passwordLinkEmail(fakeDb().db, 'a-token-of-some-length')).toBeNull();
    expect(await passwordLinkEmail(db, 42)).toBeNull();
  });
});

describe('usePasswordLink', () => {
  it('claims the link once, sets the password, switches the account on and unlocks it, and closes its other links', async () => {
    const { db, queries } = fakeDb([
      ['UPDATE password_links SET used_at = now() WHERE token_hash', [[{ user_id: 'u1', purpose: 'setup' }], 1]],
      ['UPDATE users SET password_hash', [[{ id: 'u1', email: USER.email }], 1]],
    ]);
    expect(await usePasswordLink(db, 'a-token-of-some-length', 'HASH')).toEqual({ id: 'u1', email: USER.email });
    expect(queries[0].params).toEqual([tokenHash('a-token-of-some-length')]);
    expect(queries[1].sql).toContain("is_active = (is_active OR $3 = 'setup'), failed_logins = 0, locked_until = NULL");
    expect(queries[1].sql).toContain("WHERE id = $1 AND (is_active OR $3 = 'setup')");
    expect(queries[1].params).toEqual(['u1', 'HASH', 'setup']);
    expect(queries[2]).toEqual({ sql: 'UPDATE password_links SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', params: ['u1'] });
  });

  it('passes the purpose on: an emailed reset sets the password only while the account is on, and never switches it on', async () => {
    const { db, queries } = fakeDb([
      ['UPDATE password_links SET used_at = now() WHERE token_hash', [[{ user_id: 'u1', purpose: 'reset' }], 1]],
      ['UPDATE users SET password_hash', [[], 0]],
    ]);
    // The account was switched off since: nothing set, and the caller rolls the claim back.
    expect(await usePasswordLink(db, 'a-token-of-some-length', 'HASH')).toBeNull();
    expect(queries[1].params).toEqual(['u1', 'HASH', 'reset']);
    expect(queries).toHaveLength(2);
  });

  it('changes nothing for a link that was used, expired or never existed', async () => {
    const { db, queries } = fakeDb([['UPDATE password_links SET used_at = now() WHERE token_hash', [[], 0]]]);
    expect(await usePasswordLink(db, 'a-token-of-some-length', 'HASH')).toBeNull();
    expect(queries).toHaveLength(1);
    expect(await usePasswordLink(db, undefined, 'HASH')).toBeNull();
  });
});

describe('AuthService: the password link page', () => {
  const build = (answers: Array<[string, unknown]>, mailOpts: { configured?: boolean; sent?: boolean } = {}) => {
    const { db, queries } = fakeDb(answers);
    const dataSource = { ...db, transaction: jest.fn(async (work: (m: typeof db) => unknown) => work(db)) };
    const sessions = { endAll: jest.fn(async (_userId: string) => undefined) };
    const mail = {
      configured: jest.fn(() => mailOpts.configured ?? true),
      send: jest.fn(async (_message: unknown) => mailOpts.sent ?? true),
    };
    const config = { get: (key: string) => ({ 'admin.baseUrl': 'https://platform.directmate.app' })[key] };
    const service = new AuthService(
      {} as never,
      {} as never,
      dataSource as never,
      {} as never,
      {} as never,
      {} as never,
      sessions as never,
      mail as never,
      config as never,
      {} as never,
    );
    return { service, queries, sessions, mail };
  };

  it('sets a bcrypt hash of the chosen password and ends every session the account had', async () => {
    const t = build([
      ['UPDATE password_links SET used_at = now() WHERE token_hash', [[{ user_id: 'u1', purpose: 'setup' }], 1]],
      ['UPDATE users SET password_hash', [[{ id: 'u1', email: USER.email }], 1]],
    ]);
    expect(await t.service.setPasswordFromLink('a-token-of-some-length', 'новий-пароль-1')).toEqual({ email: USER.email });
    const hash = t.queries.find((q) => q.sql.startsWith('UPDATE users SET password_hash'))!.params[1] as string;
    expect(await bcrypt.compare('новий-пароль-1', hash)).toBe(true);
    expect(t.sessions.endAll).toHaveBeenCalledWith('u1');
  });

  it("answers link_invalid for a link it can't use, and on the page's check", async () => {
    const t = build([]);
    await expect(t.service.setPasswordFromLink('a-token-of-some-length', 'новий-пароль-1')).rejects.toMatchObject({
      response: { details: { code: 'link_invalid' } },
    });
    await expect(t.service.passwordLink('a-token-of-some-length')).rejects.toMatchObject({
      response: { details: { code: 'link_invalid' } },
    });
    expect(t.sessions.endAll).not.toHaveBeenCalled();
    const ok = build([['SELECT u.email', [{ email: USER.email }]]]);
    expect(await ok.service.passwordLink('a-token-of-some-length')).toEqual({ email: USER.email });
  });
});

describe('AuthService: «Забули пароль?»', () => {
  const build = (answers: Array<[string, unknown]>, mailOpts: { configured?: boolean; sent?: boolean } = {}) => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const query = jest.fn(async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: s, params });
      return answers.find(([prefix]) => s.startsWith(prefix))?.[1] ?? [];
    });
    const mail = {
      configured: jest.fn(() => mailOpts.configured ?? true),
      send: jest.fn(async (_message: { to: string; subject: string; text: string; html: string }) => mailOpts.sent ?? true),
    };
    const config = { get: (key: string) => ({ 'admin.baseUrl': 'https://platform.directmate.app' })[key] };
    const service = new AuthService(
      {} as never,
      {} as never,
      { query } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      mail as never,
      config as never,
      {} as never,
    );
    return { service, queries, mail };
  };
  const ACTIVE: [string, unknown] = ['SELECT id, email FROM users', [{ id: 'u1', email: 'owner@store.ua' }]];

  it('emails an active account a one-hour reset link to the same page', async () => {
    const t = build([ACTIVE, ['SELECT count(*)::int AS n FROM password_links', [{ n: 0 }]]]);
    expect(await t.service.sendPasswordReset(' Owner@Store.ua ')).toBe('sent');
    expect(t.queries[0].sql).toContain('lower(email) = lower($1) AND is_active');
    expect(t.queries[0].params).toEqual(['Owner@Store.ua']);
    const insert = t.queries.find((q) => q.sql.startsWith('INSERT INTO password_links'))!;
    expect(insert.params.slice(1)).toEqual(['u1', 'reset', 1]);
    const message = t.mail.send.mock.calls[0][0];
    expect(message.to).toBe('owner@store.ua');
    expect(message.subject).toBe('Відновлення пароля DirectMate');
    const link = message.text.match(/https:\/\/platform\.directmate\.app\/set-password#t=\S+/)![0];
    expect(insert.params[0]).toBe(tokenHash(link.split('#t=')[1]));
    expect(message.html).toContain(link);
  });

  it('sends nothing to an address with no active account, past the hourly limit, or without a mail key', async () => {
    const none = build([]);
    expect(await none.service.sendPasswordReset('nobody@store.ua')).toBe('no_account');
    expect(none.mail.send).not.toHaveBeenCalled();

    const busy = build([ACTIVE, ['SELECT count(*)::int AS n FROM password_links', [{ n: MAX_RESETS_PER_HOUR }]]]);
    expect(await busy.service.sendPasswordReset('owner@store.ua')).toBe('limit');
    expect(busy.queries.some((q) => q.sql.startsWith('INSERT'))).toBe(false);

    const keyless = build([ACTIVE, ['SELECT count(*)::int AS n FROM password_links', [{ n: 0 }]]], { configured: false });
    expect(await keyless.service.sendPasswordReset('owner@store.ua')).toBe('no_mail');
    expect(keyless.queries.some((q) => q.sql.startsWith('INSERT'))).toBe(false);

    const refused = build([ACTIVE, ['SELECT count(*)::int AS n FROM password_links', [{ n: 0 }]]], { sent: false });
    expect(await refused.service.sendPasswordReset('owner@store.ua')).toBe('failed');
  });

  it('answers every address alike and at once, the email going in the background', () => {
    const t = build([]);
    expect(t.service.requestPasswordReset('nobody@store.ua')).toEqual({ ok: true });
    expect(t.service.requestPasswordReset('owner@store.ua')).toEqual({ ok: true });
  });

  it('writes the email in Ukrainian, with the link, how long it works and what to do if they did not ask', () => {
    const message = resetEmail('owner@store.ua', 'https://platform.directmate.app/set-password#t=abc');
    expect(message.text).toContain('https://platform.directmate.app/set-password#t=abc');
    expect(message.text).toContain('Воно діє 1 годину');
    expect(message.text).toContain('просто проігноруйте цей лист');
    expect(message.html).toContain('href="https://platform.directmate.app/set-password#t=abc"');
  });
});
