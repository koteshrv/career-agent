import crypto from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { hashClientIp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { meter } from '../src/saas/ai';
import { purgeDeletedAccounts } from '../src/saas/auth';
import { accountFor, getUsage, refund, reserve } from '../src/saas/credits';
import { normalizeEmail } from '../src/saas/referrals';

const ORIGIN = 'http://localhost:5173';
const json = { origin: ORIGIN, 'content-type': 'application/json' };
const DAY = 86_400_000;

let n = 0;
const fresh = () => ++n;
/** A distinct public IP per call (its own /24, so no sign-in rate limit is shared). */
const ip = () => `8.8.${fresh()}.7`;

type U = { id: string; cookie: string; ip: string };
/** A verified user with a session from `ipAddr`, created `ageHours` ago. */
async function user(opts: { email?: string; ageHours?: number; ip?: string } = {}): Promise<U> {
  const email = opts.email ?? `u${fresh()}-${Date.now()}@example.com`;
  const at = ip();
  const ipAddr = opts.ip ?? at;
  const { rows } = await pool.query(
    `INSERT INTO users (email, email_verified, sign_in_method, created_at) VALUES ($1, TRUE, 'email', NOW() - make_interval(hours => $2::int)) RETURNING id`,
    [email, opts.ageHours ?? 0]
  );
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id, user_id, expires_at, ip_hash) VALUES ($1, $2, NOW() + INTERVAL '1 day', $3)`,
    [crypto.createHash('sha256').update(token).digest('hex'), rows[0].id, hashClientIp(ipAddr)]
  );
  return { id: rows[0].id, cookie: `ca_session=${token}`, ip: ipAddr };
}

const summary = (u: U) => app.inject({ method: 'GET', url: '/v1/referrals', headers: { cookie: u.cookie } });
const codeOf = async (u: U) => (await summary(u)).json().code as string;
const claim = (u: U, code: string, fromIp = u.ip) =>
  app.inject({
    method: 'POST', url: '/v1/referrals/claim', payload: JSON.stringify({ code }),
    headers: { ...json, cookie: u.cookie, 'x-trusted-client-ip': fromIp },
  });
const bonusRows = async (userId: string) =>
  (await pool.query('SELECT quarters, used_quarters, reason FROM ai_bonus_credits WHERE user_id = $1 ORDER BY expires_at', [userId])).rows;
const referralRow = async (refereeId: string) =>
  (await pool.query('SELECT status, reason, rewarded_at, ip_hash FROM referrals WHERE referee_user_id = $1', [refereeId])).rows[0];

beforeAll(async () => {
  await app.ready();
  config.googleClientId = 'google-id';
  config.googleClientSecret = 'google-secret';
});

beforeEach(async () => {
  await pool.query('TRUNCATE users, email_codes, subscriptions CASCADE');
});
afterEach(() => {
  delete process.env.REFERRAL_MONTHLY_CAP;
});

describe('referral codes', () => {
  it('makes one code per user, lazily, and keeps it', async () => {
    const u = await user();
    expect((await pool.query('SELECT referral_code FROM users WHERE id = $1', [u.id])).rows[0].referral_code).toBeNull();
    const first = await summary(u);
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    const body = first.json();
    expect(body.code).toMatch(/^[0-9a-hjkmnp-tv-z]{8}$/);
    expect(body).toEqual({
      code: body.code, url: `${config.webAppUrl}/?ref=${body.code}`, rewarded_this_month: 0, cap: 10,
      total_rewarded: 0, pending: 0, credits_per_referral: 20, bonus_credits_left: 0, bonus_expires_at: null,
    });
    expect(await codeOf(u)).toBe(body.code);
    expect(await codeOf(await user())).not.toBe(body.code);
  });

  it('needs a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/referrals' })).statusCode).toBe(401);
  });

  it('normalizes emails: case, +tags, and Gmail dots', () => {
    expect(normalizeEmail('A.Sha+jobs@GoogleMail.com')).toBe('asha@gmail.com');
    expect(normalizeEmail('a.sha+x@example.com')).toBe('a.sha@example.com');
  });
});

describe('claiming', () => {
  it('rewards both sides after an email-code sign-up, once', async () => {
    const referrer = await user();
    const code = await codeOf(referrer);

    const email = `new${fresh()}@example.com`;
    const fromIp = ip();
    vi.spyOn(crypto, 'randomInt').mockReturnValue(123456 as any);
    const headers = { ...json, 'x-trusted-client-ip': fromIp };
    expect((await app.inject({ method: 'POST', url: '/v1/auth/email/start', headers, payload: JSON.stringify({ email }) })).statusCode).toBe(200);
    const verify = await app.inject({ method: 'POST', url: '/v1/auth/email/verify', headers, payload: JSON.stringify({ email, code: '123456' }) });
    expect(verify.statusCode).toBe(200);
    const s = verify.cookies.find((c) => c.name === 'ca_session')!;
    const referee: U = { id: verify.json().user.id, cookie: `ca_session=${s.value}`, ip: fromIp };

    const res = await claim(referee, code.toUpperCase());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'rewarded', credits: 20 });
    expect(await referralRow(referee.id)).toMatchObject({ status: 'rewarded', reason: null, ip_hash: hashClientIp(fromIp) });
    expect(await bonusRows(referee.id)).toEqual([{ quarters: 80, used_quarters: 0, reason: 'referred' }]);
    expect(await bonusRows(referrer.id)).toEqual([{ quarters: 80, used_quarters: 0, reason: 'referral' }]);

    const mine = (await summary(referrer)).json();
    expect(mine).toMatchObject({ rewarded_this_month: 1, total_rewarded: 1, pending: 0, bonus_credits_left: 20 });
    const expires = new Date(mine.bonus_expires_at).getTime();
    expect(Math.abs(expires - (Date.now() + 60 * DAY))).toBeLessThan(60_000);

    // Only once, whatever the code.
    expect((await claim(referee, code)).statusCode).toBe(409);
    expect((await claim(referee, await codeOf(await user()))).json()).toMatchObject({ code: 'already_claimed' });
    expect(await bonusRows(referee.id)).toHaveLength(1);
  });

  it('rewards a Google sign-up claimed right after the callback', async () => {
    const referrer = await user();
    const code = await codeOf(referrer);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const body = String(input).includes('token') ? { access_token: 'at' } : { sub: 'g-ref', email: 'g@example.com', email_verified: true };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const start = await app.inject({ method: 'GET', url: `/v1/auth/oauth/google?return_to=${encodeURIComponent(`${ORIGIN}/auth/callback`)}` });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const fromIp = ip();
    const cb = await app.inject({
      method: 'GET', url: `/v1/auth/oauth/google/callback?code=c&state=${state}`,
      headers: { cookie: `ca_oauth=${state}`, 'x-trusted-client-ip': fromIp },
    });
    expect(cb.statusCode).toBe(302);
    const s = cb.cookies.find((c) => c.name === 'ca_session')!;
    const id = (await pool.query(`SELECT id FROM users WHERE email = 'g@example.com'`)).rows[0].id;
    const res = await claim({ id, cookie: `ca_session=${s.value}`, ip: fromIp }, code);
    expect(res.json()).toEqual({ status: 'rewarded', credits: 20 });
  });

  it('404s an unknown or malformed code without recording anything', async () => {
    const u = await user();
    for (const code of ['zzzzzzzz', 'nope', '../etc', '']) {
      expect((await claim(u, code)).statusCode).toBe(404);
    }
    expect((await claim(u, 42 as any)).statusCode).toBe(400);
    expect((await pool.query('SELECT 1 FROM referrals')).rowCount).toBe(0);
  });

  it('records each failed check as rejected, with no credits', async () => {
    const referrer = await user({ email: `a.sha+main${fresh()}@gmail.com` });
    const code = await codeOf(referrer);
    const local = (await pool.query('SELECT email FROM users WHERE id = $1', [referrer.id])).rows[0].email.split('+')[0];

    const self = await claim(referrer, code);
    const old = await user({ ageHours: 25 });
    const unverified = await user();
    await pool.query('UPDATE users SET email_verified = FALSE WHERE id = $1', [unverified.id]);
    const twin = await user({ email: `${local.replace('.', '')}@googlemail.com` });
    const sameNet = await user();
    const cases: [U, string][] = [[old, 'account_not_new'], [unverified, 'email_unverified'], [twin, 'self_referral']];
    expect(self.json()).toEqual({ status: 'rejected', reason: 'self_referral' });
    for (const [u, reason] of cases) {
      expect((await claim(u, code)).json()).toEqual({ status: 'rejected', reason });
      expect(await referralRow(u.id)).toMatchObject({ status: 'rejected', reason, rewarded_at: null });
    }
    // Signing up from a network the referrer's sessions came from.
    expect((await claim(sameNet, code, referrer.ip)).json()).toEqual({ status: 'rejected', reason: 'same_network' });
    // Referred before: the rejection stands, a second claim is refused.
    expect((await claim(sameNet, code, ip())).statusCode).toBe(409);

    expect((await pool.query('SELECT 1 FROM ai_bonus_credits')).rowCount).toBe(0);
    expect((await summary(referrer)).json()).toMatchObject({ rewarded_this_month: 0, total_rewarded: 0, pending: 0 });
  });

  it('stops rewarding at the monthly cap, and starts again next month', async () => {
    process.env.REFERRAL_MONTHLY_CAP = '2';
    const referrer = await user();
    const code = await codeOf(referrer);
    for (const expected of ['rewarded', 'rewarded', 'capped']) {
      expect((await claim(await user(), code)).json().status).toBe(expected);
    }
    expect((await summary(referrer)).json()).toMatchObject({ rewarded_this_month: 2, cap: 2, total_rewarded: 2, pending: 1, bonus_credits_left: 40 });

    // The month rolls over: last month's rewards no longer count against the cap.
    await pool.query(`UPDATE referrals SET rewarded_at = date_trunc('month', NOW()) - INTERVAL '1 day' WHERE status = 'rewarded'`);
    expect((await claim(await user(), code)).json()).toEqual({ status: 'rewarded', credits: 20 });
    expect((await summary(referrer)).json()).toMatchObject({ rewarded_this_month: 1, total_rewarded: 3, pending: 1 });
  });

  it('purging a deleted account deletes its referral rows and bonus credits; the other side keeps its own', async () => {
    const referrer = await user();
    const code = await codeOf(referrer);
    const referee = await user();
    await claim(referee, code);
    const del = async (u: U) => {
      expect((await app.inject({ method: 'DELETE', url: '/v1/account', headers: { ...json, cookie: u.cookie } })).statusCode).toBe(204);
      // Until the purge the rows stay, and the deleted account's code no longer works.
      expect((await pool.query('SELECT 1 FROM referrals')).rowCount).toBe(1);
      await pool.query(`UPDATE users SET deleted_at = NOW() - INTERVAL '91 days' WHERE id = $1`, [u.id]);
      expect(await purgeDeletedAccounts(app.log)).toEqual({ purged: 1 });
    };

    await del(referee);
    expect((await pool.query('SELECT 1 FROM referrals')).rowCount).toBe(0);
    expect(await bonusRows(referee.id)).toEqual([]);
    expect(await bonusRows(referrer.id)).toHaveLength(1);

    const other = await user();
    await claim(other, code);
    await del(referrer);
    expect((await pool.query('SELECT 1 FROM referrals')).rowCount).toBe(0);
    expect(await bonusRows(other.id)).toHaveLength(1);
  });
});

describe('bonus credits', () => {
  /** Bonus rows for `u`: [credits, days to expiry]. */
  async function grant(userId: string, ...rows: [number, number][]) {
    for (const [credits, days] of rows) {
      await pool.query(
        `INSERT INTO ai_bonus_credits (user_id, quarters, reason, expires_at) VALUES ($1, $2, 'test', NOW() + make_interval(days => $3::int))`,
        [userId, credits * 4, days]
      );
    }
  }
  const left = async (userId: string) =>
    (await pool.query('SELECT quarters - used_quarters AS left FROM ai_bonus_credits WHERE user_id = $1 ORDER BY expires_at', [userId])).rows.map((r) => r.left);

  it('spends the monthly pool first, then the earliest-expiring bonus, never an expired one', async () => {
    const u = await user();
    await grant(u.id, [5, -1], [3, 10], [20, 80]); // expired, soonest, later
    const a = await accountFor(u.id); // Free: 10 credits = 40 quarters
    expect(await reserve(u.id, 36, a)).toEqual({ monthlyQ: 36, bonus: [] });
    const r = (await reserve(u.id, 20, a))!; // 4 from the pool, 12 (all of the 3) then 4 from the later one
    expect(r.monthlyQ).toBe(4);
    expect(r.bonus.map((b) => b.q)).toEqual([12, 4]);
    expect(await left(u.id)).toEqual([20, 0, 76]);
    expect(await reserve(u.id, 77, a)).toBeNull(); // only 76 left: nothing taken
    expect(await left(u.id)).toEqual([20, 0, 76]);
    expect((await getUsage(u.id, a)).credits).toEqual({ used: 10, limit: 10, bonus: 19, bonus_expires_at: expect.any(String) });
  });

  it('refunds go back where they came from: the bonus first, then the pool', async () => {
    const u = await user();
    await grant(u.id, [2, 10]);
    const a = await accountFor(u.id);
    const r = (await reserve(u.id, 44, a))!; // 40 from the pool, 4 from the bonus
    expect(await left(u.id)).toEqual([4]);
    await refund(u.id, 6, a, r);
    expect(await left(u.id)).toEqual([8]);
    expect((await getUsage(u.id, a)).credits.used).toBe(9.5);
    await refund(u.id, 100, a, r); // the rest, and no more
    expect((await getUsage(u.id, a)).credits).toMatchObject({ used: 0, bonus: 2 });

    // Through meter(): a failed model call gives a bonus-funded draft back.
    await reserve(u.id, 40, a);
    const g = { userId: u.id, account: a };
    const failed = await meter(g, 'ai_drafts', 1, () => Promise.reject(new Error('down')), (t) => t);
    expect(failed).toMatchObject({ ok: false, code: 'upstream' });
    expect(await left(u.id)).toEqual([8]);
    const ok = await meter(g, 'ai_drafts', 1, async () => ({ text: '{}', model: 'm', tokensIn: 1, tokensOut: 1 }), (t) => t);
    expect(ok).toMatchObject({ ok: true, creditsLeft: 1 });
    expect(await left(u.id)).toEqual([4]);
  });

  it('shows in the session usage', async () => {
    const u = await user();
    await grant(u.id, [20, 90]);
    const res = await app.inject({ method: 'GET', url: '/v1/auth/session', headers: { cookie: u.cookie } });
    expect(res.json().usage).toMatchObject({
      credits: { used: 0, limit: 10, bonus: 20, bonus_expires_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) },
      creditsIncluded: 10, creditsUsed: 0,
    });
  });
});
