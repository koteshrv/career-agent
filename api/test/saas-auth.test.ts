import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { reconcileSubscriptions } from '../src/saas/billing';
import { decrypt } from '../src/saas/storage';
import { redis } from '../src/redis';

const ORIGIN = 'http://localhost:5173';
const CODE = 123456;
const json = { origin: ORIGIN, 'content-type': 'application/json' };

const post = (url: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, headers: { ...json, ...headers }, payload: JSON.stringify(body) });
const getSession = (cookie?: string) =>
  app.inject({ method: 'GET', url: '/v1/auth/session', headers: cookie ? { cookie } : {} });

let n = 0;
const freshEmail = () => `user${++n}-${Date.now()}@example.com`;

function cookieOf(res: { cookies: { name: string; value: string }[] }, name = 'ca_session'): string {
  const c = res.cookies.find((x) => x.name === name);
  if (!c) throw new Error(`no ${name} cookie`);
  return `${name}=${c.value}`;
}

async function signIn(email: string): Promise<string> {
  vi.spyOn(crypto, 'randomInt').mockReturnValue(CODE as any);
  expect((await post('/v1/auth/email/start', { email })).statusCode).toBe(200);
  const res = await post('/v1/auth/email/verify', { email, code: String(CODE) });
  expect(res.statusCode).toBe(200);
  return cookieOf(res);
}

beforeAll(async () => {
  await app.ready();
  config.googleClientId = 'google-id';
  config.googleClientSecret = 'google-secret';
  config.githubClientId = 'github-id';
  config.githubClientSecret = 'github-secret';
  config.cronToken = 'cron-secret';
});

beforeEach(async () => {
  await pool.query('TRUNCATE users, email_codes, subscriptions, invoices CASCADE');
});

describe('email code sign-in', () => {
  it('signs in a new user, sets a session cookie and accepts it', async () => {
    const email = freshEmail();
    vi.spyOn(crypto, 'randomInt').mockReturnValue(CODE as any);
    const start = await post('/v1/auth/email/start', { email: email.toUpperCase() });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toEqual({ sent: true });
    const stored = await pool.query('SELECT code_hash FROM email_codes WHERE email = $1', [email]);
    expect(stored.rows[0].code_hash).not.toContain(String(CODE));

    const res = await post('/v1/auth/email/verify', { email, code: String(CODE) });
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === 'ca_session')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 2592000 });
    expect(res.json()).toMatchObject({
      user: { email, name: null, avatarUrl: null, emailVerified: true, signInMethod: 'email' },
      subscription: { plan: 'free', status: 'none', interval: null, currency: null, provider: null },
      usage: { credits: { used: 0, limit: 10 }, weights: { evaluate: 0.5, evaluate_bulk: 2, tailor: 1, answer: 0.25 }, creditsIncluded: 10, creditsUsed: 0 },
      entitlements: ['ai_evaluate', 'ai_drafts', 'ai_resume_import', 'ai_tailor'],
    });

    // Only the token's hash is stored, and the code is single use.
    const sessions = await pool.query('SELECT id FROM sessions');
    expect(sessions.rows).toEqual([{ id: crypto.createHash('sha256').update(cookie.value).digest('hex') }]);
    expect((await post('/v1/auth/email/verify', { email, code: String(CODE) })).statusCode).toBe(400);

    const session = await getSession(`ca_session=${cookie.value}`);
    expect(session.statusCode).toBe(200);
    expect(session.headers['cache-control']).toBe('no-store');
    expect(session.json().user.email).toBe(email);
  });

  it('answers 200 {user: null} when signed out or the cookie is unknown', async () => {
    for (const res of [await getSession(), await getSession('ca_session=nope')]) {
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.json()).toEqual({ user: null });
    }
  });

  it('rejects a malformed address', async () => {
    const res = await post('/v1/auth/email/start', { email: 'not-an-email' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'invalid_input' });
  });

  it('limits sends per address to one a minute', async () => {
    const email = freshEmail();
    expect((await post('/v1/auth/email/start', { email })).statusCode).toBe(200);
    const res = await post('/v1/auth/email/start', { email });
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe('rate_limited');
    expect(res.headers['retry-after']).toBe('60');
  });

  it('limits sends per IP block to twenty an hour with a Turnstile JWT, five without', async () => {
    // A mail budget large enough that the daily per-block share (below) is not
    // what trips here: this is the hourly burst limit.
    const daily = config.emailDailyLimit;
    config.emailDailyLimit = 1000;
    try {
      const human = { 'x-trusted-client-ip': '198.51.100.7', authorization: `Bearer ${(app as any).jwt.sign({ human: true })}` };
      for (let i = 0; i < 20; i++) {
        expect((await post('/v1/auth/email/start', { email: freshEmail() }, human)).statusCode).toBe(200);
      }
      // Same /24, different host.
      const res = await post('/v1/auth/email/start', { email: freshEmail() }, { ...human, 'x-trusted-client-ip': '198.51.100.99' });
      expect(res.statusCode).toBe(429);

      const bare = { 'x-trusted-client-ip': '198.51.101.7' };
      for (let i = 0; i < 5; i++) {
        expect((await post('/v1/auth/email/start', { email: freshEmail() }, bare)).statusCode).toBe(200);
      }
      expect((await post('/v1/auth/email/start', { email: freshEmail() }, bare)).statusCode).toBe(429);
      const forged = { ...bare, authorization: `Bearer ${(app as any).jwt.sign({ human: true }, { key: 'not-the-secret' })}` };
      expect((await post('/v1/auth/email/start', { email: freshEmail() }, forged)).statusCode).toBe(429);
    } finally {
      config.emailDailyLimit = daily;
    }
  });

  it('leaves the global daily budget for other subnets', async () => {
    // The global EMAIL_DAILY_LIMIT breaker is the mail quota; no single block
    // may spend it all (that would deny email sign-in to everyone).
    const share = Math.max(3, Math.ceil(config.emailDailyLimit / 20));
    expect(share).toBeLessThan(config.emailDailyLimit);
    for (let i = 0; i < share; i++) {
      const res = await post('/v1/auth/email/start', { email: freshEmail() }, { 'x-trusted-client-ip': '203.0.113.7' });
      expect(res.statusCode).toBe(200);
    }
    // Same /24, a different host: this block's share of the day is spent.
    const blocked = await post('/v1/auth/email/start', { email: freshEmail() }, { 'x-trusted-client-ip': '203.0.113.200' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().code).toBe('rate_limited');
    // Another block still gets through, so the breaker has not tripped.
    const other = await post('/v1/auth/email/start', { email: freshEmail() }, { 'x-trusted-client-ip': '203.0.114.9' });
    expect(other.statusCode).toBe(200);
  });

  it('burns the code after five wrong attempts', async () => {
    const email = freshEmail();
    vi.spyOn(crypto, 'randomInt').mockReturnValue(CODE as any);
    await post('/v1/auth/email/start', { email });
    for (let i = 0; i < 4; i++) {
      const res = await post('/v1/auth/email/verify', { email, code: '000000' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'That code is not right or has expired.', code: 'invalid_code' });
    }
    const fifth = await post('/v1/auth/email/verify', { email, code: '000000' });
    expect(fifth.json().error).toMatch(/request a new code/);
    const right = await post('/v1/auth/email/verify', { email, code: String(CODE) });
    expect(right.statusCode).toBe(400);
    expect(right.json().code).toBe('invalid_code');
  });

  it('stops verifying an address after 15 wrong codes in a day', async () => {
    const email = freshEmail();
    vi.spyOn(crypto, 'randomInt').mockReturnValue(CODE as any);
    await post('/v1/auth/email/start', { email });
    const key = `ratelimit:email-verify-fail:${crypto.createHash('sha256').update(email).digest('hex')}`;
    await redis.set(key, 14, 'EX', 600); // earlier codes today
    expect((await post('/v1/auth/email/verify', { email, code: '000000' })).statusCode).toBe(400); // the 15th
    const right = await post('/v1/auth/email/verify', { email, code: String(CODE) });
    expect(right.statusCode).toBe(429);
    expect(right.json().code).toBe('rate_limited');
    await redis.del(key);
    expect((await post('/v1/auth/email/verify', { email, code: String(CODE) })).statusCode).toBe(200);
  });

  it('a new code replaces the previous one', async () => {
    const email = freshEmail();
    vi.spyOn(crypto, 'randomInt').mockReturnValueOnce(111111 as any).mockReturnValueOnce(222222 as any);
    await post('/v1/auth/email/start', { email });
    await redis.del(...(await redis.keys('ratelimit:email-start-1m:*')));
    await post('/v1/auth/email/start', { email });
    expect((await post('/v1/auth/email/verify', { email, code: '111111' })).statusCode).toBe(400);
    expect((await post('/v1/auth/email/verify', { email, code: '222222' })).statusCode).toBe(200);
  });

  it('rejects an expired code', async () => {
    const email = freshEmail();
    vi.spyOn(crypto, 'randomInt').mockReturnValue(CODE as any);
    await post('/v1/auth/email/start', { email });
    await pool.query(`UPDATE email_codes SET expires_at = NOW() - INTERVAL '1 second'`);
    expect((await post('/v1/auth/email/verify', { email, code: String(CODE) })).statusCode).toBe(400);
  });
});

describe('sessions', () => {
  it('slides the expiry at most once a day and re-sets the cookie', async () => {
    const cookie = await signIn(freshEmail());
    expect((await getSession(cookie)).cookies).toEqual([]);
    await pool.query(`UPDATE sessions SET last_seen_at = NOW() - INTERVAL '2 days', expires_at = NOW() + INTERVAL '1 day'`);
    const res = await getSession(cookie);
    expect(res.statusCode).toBe(200);
    expect(res.cookies[0].maxAge).toBeGreaterThan(29 * 86400);
  });

  it('never extends past 90 days from sign-in', async () => {
    const cookie = await signIn(freshEmail());
    await pool.query(`UPDATE sessions SET created_at = NOW() - INTERVAL '90 days', last_seen_at = NOW() - INTERVAL '2 days'`);
    expect((await getSession(cookie)).statusCode).toBe(200); // still before the old expires_at
    expect((await getSession(cookie)).json().user).toBeNull(); // expiry was capped to the 90-day mark
  });

  it('signs out: deletes the row and clears the cookie, idempotently', async () => {
    const cookie = await signIn(freshEmail());
    const res = await post('/v1/auth/signout', undefined, { cookie });
    expect(res.statusCode).toBe(204);
    expect(res.cookies.find((c) => c.name === 'ca_session')?.maxAge).toBe(0);
    expect((await pool.query('SELECT 1 FROM sessions')).rowCount).toBe(0);
    expect((await getSession(cookie)).json().user).toBeNull();
    expect((await post('/v1/auth/signout')).statusCode).toBe(204);
  });

  it('deletes expired sessions on the next sign-in', async () => {
    const stale = await signIn(freshEmail());
    const live = await signIn(freshEmail());
    const id = (c: string) => crypto.createHash('sha256').update(c.split('=')[1]).digest('hex');
    await pool.query(`UPDATE sessions SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [id(stale)]);
    await signIn(freshEmail());
    const ids = (await pool.query('SELECT id FROM sessions')).rows.map((r) => r.id);
    expect(ids).not.toContain(id(stale));
    expect(ids).toContain(id(live));
    expect(ids).toHaveLength(2);
  });

  it('rotates the session on sign-in', async () => {
    const email = freshEmail();
    const first = await signIn(email);
    await redis.del(...(await redis.keys('ratelimit:email-start-1m:*')));
    await post('/v1/auth/email/start', { email }, { cookie: first });
    const res = await post('/v1/auth/email/verify', { email, code: String(CODE) }, { cookie: first });
    expect(cookieOf(res)).not.toBe(first);
    expect((await getSession(first)).json().user).toBeNull();
  });
});

describe('CSRF and CORS', () => {
  it('rejects state-changing requests from a foreign or missing Origin', async () => {
    const cookie = await signIn(freshEmail());
    for (const origin of ['https://evil.example', undefined]) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/auth/signout',
        headers: { 'content-type': 'application/json', cookie, ...(origin ? { origin } : {}) },
        payload: '{}',
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('csrf');
    }
    expect((await getSession(cookie)).statusCode).toBe(200);
  });

  it('rejects a non-JSON body', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/email/start',
      headers: { origin: ORIGIN, 'content-type': 'text/plain' },
      payload: 'email=a@b.in',
    });
    expect(res.statusCode).toBe(415);
  });

  it('lets the cron reconcile through without an Origin', async () => {
    // The CSRF hook has to skip this path, or the daily reconcile gets 403 in
    // production. 404 = the hook let it reach the route's token check.
    const res = await app.inject({ method: 'POST', url: '/v1/billing/reconcile' });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('not_found');
  });

  it('answers a credentialed preflight for an allowed origin', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/v1/account',
      headers: { origin: ORIGIN, 'access-control-request-method': 'DELETE', 'access-control-request-headers': 'content-type' },
    });
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-methods']).toContain('DELETE');
  });
});

describe('OAuth', () => {
  async function start(provider: string, returnTo: string) {
    const res = await app.inject({ method: 'GET', url: `/v1/auth/oauth/${provider}?return_to=${encodeURIComponent(returnTo)}` });
    expect(res.statusCode).toBe(302);
    const location = new URL(res.headers.location as string);
    return { location, state: location.searchParams.get('state')!, cookie: cookieOf(res, 'ca_oauth') };
  }
  const callback = (provider: string, query: string, cookie?: string) =>
    app.inject({ method: 'GET', url: `/v1/auth/oauth/${provider}/callback?${query}`, headers: cookie ? { cookie } : {} });

  function fakeProviders(google: object, githubEmails: object[] = []) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      const body = url.includes('token')
        ? { access_token: 'at' }
        : url.includes('openidconnect')
          ? google
          : url.endsWith('/user/emails')
            ? githubEmails
            : { id: 42, login: 'octo', name: null, avatar_url: 'https://a/x.png' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
  }

  it('redirects to the provider with state and an S256 PKCE challenge', async () => {
    const { location, state, cookie } = await start('google', `${ORIGIN}/auth/callback?next=%2Fdrafts`);
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('redirect_uri')).toBe(`${config.publicApiUrl}/v1/auth/oauth/google/callback`);
    expect(cookie).toBe(`ca_oauth=${state}`);
    const stored = JSON.parse((await redis.get(`oauth:${state}`))!);
    expect(stored.returnTo).toBe(`${ORIGIN}/auth/callback?next=%2Fdrafts`);
  });

  it('replaces a return_to outside the allowlist with the default', async () => {
    for (const bad of ['https://evil.example/auth/callback', `${ORIGIN}/elsewhere`, 'javascript:alert(1)']) {
      const { state } = await start('google', bad);
      expect(JSON.parse((await redis.get(`oauth:${state}`))!).returnTo).toBe(`${config.webAppUrl}/auth/callback`);
    }
  });

  it('refuses a callback whose state does not match the browser cookie, and a reused state', async () => {
    fakeProviders({ sub: 'g1', email: 'x@example.com', email_verified: true });
    const { state, cookie } = await start('google', `${ORIGIN}/auth/callback`);
    const forged = await callback('google', `code=c&state=${state}`);
    expect(new URL(forged.headers.location as string).searchParams.get('error')).toBe('state_mismatch');

    expect((await callback('google', `code=c&state=${state}`, cookie)).cookies.some((c) => c.name === 'ca_session')).toBe(true);
    const replay = await callback('google', `code=c&state=${state}`, cookie);
    expect(new URL(replay.headers.location as string).searchParams.get('error')).toBe('state_mismatch');
  });

  it('signs in with Google, linking to an existing account by verified email', async () => {
    const email = freshEmail();
    await signIn(email);
    const existing = (await pool.query('SELECT id FROM users')).rows[0].id;
    const fetchSpy = fakeProviders({ sub: 'g-123', email, email_verified: true, name: 'Asha', picture: 'https://p/a.png' });

    const { state, cookie } = await start('google', `${ORIGIN}/auth/callback?next=%2Fdrafts`);
    const res = await callback('google', `code=the-code&state=${state}`, cookie);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`${ORIGIN}/auth/callback?next=%2Fdrafts`);
    const tokenCall = fetchSpy.mock.calls.find(([u]) => String(u).includes('token'))!;
    expect(String((tokenCall[1] as RequestInit).body)).toContain('code_verifier=');

    const session = (await getSession(cookieOf(res))).json();
    expect(session.user).toMatchObject({ id: existing, email, name: 'Asha', avatarUrl: 'https://p/a.png' });
    const ids = await pool.query('SELECT provider, provider_user_id, user_id FROM user_identities');
    expect(ids.rows).toEqual([{ provider: 'google', provider_user_id: 'g-123', user_id: existing }]);
  });

  it('refuses a GitHub account without a verified primary email', async () => {
    fakeProviders({}, [{ email: 'a@example.com', primary: true, verified: false }]);
    const { state, cookie } = await start('github', `${ORIGIN}/auth/callback`);
    const res = await callback('github', `code=c&state=${state}`, cookie);
    const location = new URL(res.headers.location as string);
    expect(location.origin + location.pathname).toBe(`${ORIGIN}/auth/callback`);
    expect(location.searchParams.get('error')).toBe('unverified_email');
    expect(res.cookies.some((c) => c.name === 'ca_session')).toBe(false);
  });

  it('signs in with GitHub using the primary verified email', async () => {
    fakeProviders({}, [{ email: 'Octo@Example.com', primary: true, verified: true }]);
    const { state, cookie } = await start('github', `${ORIGIN}/auth/callback`);
    const res = await callback('github', `code=c&state=${state}`, cookie);
    expect(res.headers.location).toBe(`${ORIGIN}/auth/callback`);
    expect((await getSession(cookieOf(res))).json().user).toMatchObject({ email: 'octo@example.com', signInMethod: 'github', name: 'octo' });
  });

  it('passes a cancelled sign-in back to return_to', async () => {
    const { state, cookie } = await start('google', `${ORIGIN}/auth/callback`);
    const res = await callback('google', `error=access_denied&state=${state}`, cookie);
    expect(new URL(res.headers.location as string).searchParams.get('error')).toBe('access_denied');
  });

  it('404s an unknown provider', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/auth/oauth/myspace' })).statusCode).toBe(404);
  });
});

describe('DELETE /v1/account', () => {
  const purge = (headers: Record<string, string> = { 'x-cron-token': 'cron-secret' }) =>
    app.inject({ method: 'POST', url: '/v1/cron/purge-deleted', headers });
  const users = async () => (await pool.query('SELECT id, email, deleted_at, deleted_email FROM users ORDER BY created_at')).rows;

  it('cancels the subscription, marks the user deleted, ends sessions and frees the email, keeping the rows', async () => {
    const email = freshEmail();
    const cookie = await signIn(email);
    const userId = (await pool.query('SELECT id FROM users')).rows[0].id;
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount)
       VALUES ($1, 'razorpay', 'sub_1', 'pro', 'active', 'month', 'INR', 299)`,
      [userId]
    );
    await pool.query('INSERT INTO telegram_links (user_id, chat_id) VALUES ($1, 42)', [userId]);
    await pool.query(`INSERT INTO ai_credits_used (user_id, period_start, quarters) VALUES ($1, now(), 12)`, [userId]);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    const res = await app.inject({ method: 'DELETE', url: '/v1/account', headers: { ...json, cookie } });
    expect(res.statusCode).toBe(204);
    expect(res.cookies.find((c) => c.name === 'ca_session')?.maxAge).toBe(0);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/subscriptions/sub_1/cancel');

    // Marked, not erased: the row and its data stay for the 90-day window, under a placeholder address.
    const [u] = await users();
    expect(u).toMatchObject({ id: userId, email: `deleted+${userId}@invalid` });
    expect(u.deleted_at).not.toBeNull();
    expect(decrypt(u.deleted_email, `users:${userId}:email`).toString()).toBe(email);
    expect((await pool.query('SELECT 1 FROM sessions')).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM telegram_links')).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM ai_credits_used')).rowCount).toBe(1);
    expect((await pool.query('SELECT user_id, status FROM subscriptions')).rows).toEqual([{ user_id: userId, status: 'canceled' }]);
    expect((await getSession(cookie)).json().user).toBeNull();

    // The same address opens a brand-new account (the per-address send limit is not what is under test).
    await redis.del(...(await redis.keys('ratelimit:*')));
    const again = await signIn(email);
    const rows = await users();
    expect(rows).toHaveLength(2);
    expect(rows[1].id).not.toBe(userId);
    expect(rows[1]).toMatchObject({ email, deleted_at: null });
    expect((await getSession(again)).json().user).toMatchObject({ id: rows[1].id, email });
  });

  it('refuses the deleted user on every signed-in route, cookie or extension token', async () => {
    const cookie = await signIn(freshEmail());
    const userId = (await pool.query('SELECT id FROM users')).rows[0].id;
    const ext = (await post('/v1/auth/extension-token', {}, { cookie })).json().token as string;
    expect((await app.inject({ method: 'GET', url: '/v1/account/export', headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/resumes', headers: { authorization: `Bearer ${ext}` } })).statusCode).toBe(200);

    expect((await app.inject({ method: 'DELETE', url: '/v1/account', headers: { ...json, cookie } })).statusCode).toBe(204);
    // Even a session row that survived (it should not) is refused: requireUser checks deleted_at.
    await pool.query(
      `INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')`,
      [crypto.createHash('sha256').update(cookie.split('=')[1]).digest('hex'), userId]
    );
    expect((await app.inject({ method: 'GET', url: '/v1/auth/session', headers: { cookie } })).json()).toEqual({ user: null });
    for (const url of ['/v1/account/export', '/v1/profile', '/v1/pipeline']) {
      expect((await app.inject({ method: 'GET', url, headers: { cookie } })).statusCode, url).toBe(401);
    }
    expect((await app.inject({ method: 'DELETE', url: '/v1/account', headers: { ...json, cookie } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/resumes', headers: { authorization: `Bearer ${ext}` } })).statusCode).toBe(401);
  });

  it('POST /v1/cron/purge-deleted erases accounts deleted over 90 days ago, and only those', async () => {
    for (const email of [freshEmail(), freshEmail(), freshEmail()]) {
      const cookie = await signIn(email);
      expect((await app.inject({ method: 'DELETE', url: '/v1/account', headers: { ...json, cookie } })).statusCode).toBe(204);
    }
    await signIn(freshEmail()); // a live account
    const [old, recent, boundary] = (await users()).map((u) => u.id);
    await pool.query(`UPDATE users SET deleted_at = NOW() - INTERVAL '91 days' WHERE id = $1`, [old]);
    await pool.query(`UPDATE users SET deleted_at = NOW() - INTERVAL '89 days' WHERE id = $1`, [boundary]);
    await pool.query(`INSERT INTO ai_credits_used (user_id, period_start, quarters) VALUES ($1, now(), 4), ($2, now(), 4)`, [old, recent]);

    expect((await purge({})).statusCode).toBe(404);
    expect((await purge({ 'x-cron-token': 'wrong' })).statusCode).toBe(404);
    const res = await purge();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ purged: 1 });
    const left = (await users()).map((u) => u.id);
    expect(left).toHaveLength(3);
    expect(left).not.toContain(old);
    expect((await pool.query('SELECT user_id FROM ai_credits_used')).rows).toEqual([{ user_id: recent }]);
    expect((await purge()).json()).toEqual({ purged: 0 });
  });

  it('marks the account deleted even when the provider will not cancel, and reconcile cancels later', async () => {
    const cookie = await signIn(freshEmail());
    const userId = (await pool.query('SELECT id FROM users')).rows[0].id;
    const subId = (
      await pool.query(
        `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end)
         VALUES ($1, 'razorpay', 'sub_2', 'pro', 'active', 'month', 'INR', 299, now() + interval '20 days') RETURNING id`,
        [userId]
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO invoices (id, user_id, subscription_id, provider, amount, currency, status)
       VALUES ('inv_2', $1, $2, 'razorpay', 299, 'INR', 'paid')`,
      [userId, subId]
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('down', { status: 500 }));

    const res = await app.inject({ method: 'DELETE', url: '/v1/account', headers: { ...json, cookie } });
    expect(res.statusCode).toBe(204);
    expect((await users())[0].deleted_at).not.toBeNull();
    expect((await pool.query('SELECT 1 FROM sessions')).rowCount).toBe(0);
    expect((await getSession(cookie)).json().user).toBeNull();
    // Still cancellable: a live status on a deleted user is what reconcile acts on.
    expect((await pool.query('SELECT user_id, status FROM subscriptions')).rows).toEqual([{ user_id: userId, status: 'active' }]);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ id: 'sub_2', status: 'cancelled', current_start: null, current_end: null })
    );
    expect(await reconcileSubscriptions()).toEqual({ checked: 1, updated: 1, failed: 0 });
    expect(String(fetchSpy.mock.calls[0][0])).toBe('https://api.razorpay.com/v1/subscriptions/sub_2/cancel');
    expect((await pool.query('SELECT status FROM subscriptions')).rows).toEqual([{ status: 'canceled' }]);
    // Settled: a later run leaves it alone.
    expect(await reconcileSubscriptions()).toMatchObject({ checked: 0 });

    // The purge detaches the payment records from the person.
    await pool.query(`UPDATE users SET deleted_at = NOW() - INTERVAL '91 days'`);
    expect((await purge()).json()).toEqual({ purged: 1 });
    expect((await pool.query('SELECT 1 FROM users')).rowCount).toBe(0);
    expect((await pool.query('SELECT id, user_id FROM invoices')).rows).toEqual([{ id: 'inv_2', user_id: null }]);
    expect((await pool.query('SELECT user_id, status FROM subscriptions')).rows).toEqual([{ user_id: null, status: 'canceled' }]);
  });

  it('needs a session', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/v1/account', headers: json });
    expect(res.statusCode).toBe(401);
  });
});
