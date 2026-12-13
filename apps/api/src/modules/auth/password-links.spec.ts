import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { tokenHash } from '../mcp/oauth/pkce';
import { issuePasswordLink, passwordLinkEmail, usePasswordLink } from './password-links';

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
    expect(queries[1].params).toEqual([tokenHash(token), 'u1', 48]);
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
    expect(await passwordLinkEmail(fakeDb().db, 'a-token-of-some-length')).toBeNull();
    expect(await passwordLinkEmail(db, 42)).toBeNull();
  });
});

describe('usePasswordLink', () => {
  it('claims the link once, sets the password, switches the account on and unlocks it, and closes its other links', async () => {
    const { db, queries } = fakeDb([
      ['UPDATE password_links SET used_at = now() WHERE token_hash', [[{ user_id: 'u1' }], 1]],
      ['UPDATE users SET password_hash', [[{ id: 'u1', email: USER.email }], 1]],
    ]);
    expect(await usePasswordLink(db, 'a-token-of-some-length', 'HASH')).toEqual({ id: 'u1', email: USER.email });
    expect(queries[0].params).toEqual([tokenHash('a-token-of-some-length')]);
    expect(queries[1].sql).toContain('is_active = true, failed_logins = 0, locked_until = NULL');
    expect(queries[1].params).toEqual(['u1', 'HASH']);
    expect(queries[2]).toEqual({ sql: 'UPDATE password_links SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', params: ['u1'] });
  });

  it('changes nothing for a link that was used, expired or never existed', async () => {
    const { db, queries } = fakeDb([['UPDATE password_links SET used_at = now() WHERE token_hash', [[], 0]]]);
    expect(await usePasswordLink(db, 'a-token-of-some-length', 'HASH')).toBeNull();
    expect(queries).toHaveLength(1);
    expect(await usePasswordLink(db, undefined, 'HASH')).toBeNull();
  });
});

describe('AuthService: the password link page', () => {
  const build = (answers: Array<[string, unknown]>) => {
    const { db, queries } = fakeDb(answers);
    const dataSource = { ...db, transaction: jest.fn(async (work: (m: typeof db) => unknown) => work(db)) };
    const sessions = { endAll: jest.fn(async (_userId: string) => undefined) };
    const service = new AuthService(
      {} as never,
      {} as never,
      dataSource as never,
      {} as never,
      {} as never,
      {} as never,
      sessions as never,
    );
    return { service, queries, sessions };
  };

  it('sets a bcrypt hash of the chosen password and ends every session the account had', async () => {
    const t = build([
      ['UPDATE password_links SET used_at = now() WHERE token_hash', [[{ user_id: 'u1' }], 1]],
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
