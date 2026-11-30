import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint, hashClientIp } from '../src/app';
import { pool } from '../src/db';
import { resetSlowCounts } from '../src/saas/admin';
import { lastMatchRun } from '../src/saas/matching';

const ORIGIN = 'http://localhost:5173';
const json = { origin: ORIGIN, 'content-type': 'application/json' };
const ADMIN = 'owner@example.com';

let n = 0;
type U = { id: string; email: string; cookie: string };
async function user(email = `u${++n}-${Date.now()}@example.com`): Promise<U> {
  const { rows } = await pool.query(
    `INSERT INTO users (email, email_verified, sign_in_method) VALUES ($1, TRUE, 'email') RETURNING id`, [email]
  );
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id, user_id, expires_at, ip_hash) VALUES ($1, $2, NOW() + INTERVAL '1 day', $3)`,
    [crypto.createHash('sha256').update(token).digest('hex'), rows[0].id, hashClientIp(`8.8.${++n}.7`)]
  );
  return { id: rows[0].id, email, cookie: `ca_session=${token}` };
}
let admin: U;
const PROXY = 'proxy-secret-for-tests';
const proxyHeaders = (email: string) => ({ 'x-admin-proxy-token': PROXY, 'x-admin-proxy-email': email });
// The admin reaches /v1/admin/* only through the dashboard proxy; everyone else sends their session cookie, which must not count.
const call = (u: U | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, headers: { ...json, ...(u === admin ? proxyHeaders(ADMIN) : u ? { cookie: u.cookie } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
const asCookie = (u: U, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, headers: { ...json, cookie: u.cookie }, payload: body === undefined ? undefined : JSON.stringify(body) });
const as = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) => call(admin, method, url, body);
// The overview serves cached job counts and refreshes them in the background (slow() in src/saas/admin.ts): drop the cache and
// wait for fresh ones.
async function jobCounts(): Promise<{ total: number; active: number; visible: number }> {
  resetSlowCounts();
  return vi.waitFor(async () => {
    const j = (await as('GET', '/v1/admin/overview')).json().jobs;
    if (j.total == null || j.active == null || j.visible == null) throw new Error('not counted yet');
    return j;
  });
}

async function job(company: string, title: string, url = `https://jobs.example.com/${crypto.randomUUID()}`) {
  const { rows } = await pool.query(
    `INSERT INTO jobs (id, job_fingerprint, company, title, url, status) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'active') RETURNING id`,
    [computeJobFingerprint(url), company, title, url]
  );
  return { id: rows[0].id as string, url };
}

beforeAll(async () => {
  process.env.ADMIN_EMAILS = ` ${ADMIN.toUpperCase()} , other-admin@example.com`;
  process.env.ADMIN_PROXY_TOKEN = PROXY;
  await app.ready();
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, jobs, admin_audit, subscriptions CASCADE');
  admin = await user(ADMIN);
});

describe('access', () => {
  it('is 401 for everything but the dashboard proxy, on every route, even with an admin\'s own session cookie', async () => {
    const plain = await user();
    const id = plain.id;
    const routes: ['GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', string, unknown?][] = [
      ['GET', '/v1/admin/overview'], ['GET', '/v1/admin/users'], ['GET', `/v1/admin/users/${id}`],
      ['POST', `/v1/admin/users/${id}/credits`, { amount: 1, reason: 'x' }], ['POST', `/v1/admin/users/${id}/pass`, { plan: 'pro', days: 1 }],
      ['DELETE', `/v1/admin/users/${id}`, { confirm: plain.email }], ['GET', `/v1/admin/jobs/${id}`],
      ['POST', `/v1/admin/jobs/${id}/hide`, { reason: 'x' }], ['POST', `/v1/admin/jobs/${id}/unhide`], ['DELETE', `/v1/admin/jobs/${id}`],
      ['POST', '/v1/admin/companies/hide', { company: 'x', reason: 'x' }], ['GET', '/v1/admin/payments'],
      ['POST', '/v1/admin/run/embed'], ['GET', '/v1/admin/audit'], ['POST', '/v1/admin/reports/seen'],
      ['GET', '/v1/admin/reports'], ['PATCH', `/v1/admin/reports/feedback/${id}`, { status: 'seen' }], ['POST', '/v1/admin/reports/bulk', { status: 'seen', items: [{ source: 'feedback', id }] }],
      ['GET', '/v1/admin/announcement'], ['PUT', '/v1/admin/announcement', { text: 'x' }], ['DELETE', '/v1/admin/announcement'],
      ['GET', `/v1/admin/users/${id}/activity`], ['GET', '/v1/admin/growth'], ['GET', '/v1/admin/referrals'], ['GET', '/v1/admin/system'],
    ];
    for (const [m, url, body] of routes) {
      expect((await call(null, m, url, body ?? {})).statusCode, `${m} ${url} signed out`).toBe(401);
      expect((await call(plain, m, url, body ?? {})).statusCode, `${m} ${url} non-admin`).toBe(401);
      expect((await asCookie(admin, m, url, body ?? {})).statusCode, `${m} ${url} admin cookie`).toBe(401);
      if (m !== 'DELETE' || url.includes('/jobs/')) expect((await call(admin, m, url, body ?? {})).statusCode, `${m} ${url} proxy`).not.toBe(401);
    }
    expect((await pool.query('SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL', [id])).rowCount).toBe(1);
  });

  it('nobody is admin with ADMIN_EMAILS unset', async () => {
    const saved = process.env.ADMIN_EMAILS;
    delete process.env.ADMIN_EMAILS;
    expect((await as('GET', '/v1/admin/overview')).statusCode).toBe(401);
    process.env.ADMIN_EMAILS = saved;
  });

  it('does not expose isAdmin in the session', async () => {
    const me = await app.inject({ method: 'GET', url: '/v1/auth/session', headers: { cookie: admin.cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.isAdmin).toBeUndefined();
  });

  it('accepts the dashboard proxy only with the token, an admin email and no cf-connecting-ip', async () => {
    try {
      const go = (h: Record<string, string>) => app.inject({ method: 'GET', url: '/v1/admin/overview', headers: h });
      const ok = { 'x-admin-proxy-token': 'proxy-secret-for-tests', 'x-admin-proxy-email': ` ${ADMIN.toUpperCase()} ` };
      expect((await go({})).statusCode).toBe(401);
      expect((await go({ ...ok, 'x-admin-proxy-token': 'wrong' })).statusCode).toBe(401);
      expect((await go({ ...ok, 'x-admin-proxy-email': 'plain@example.com' })).statusCode).toBe(401);
      expect((await go({ ...ok, 'cf-connecting-ip': '1.2.3.4' })).statusCode).toBe(401);
      expect((await go(ok)).statusCode).toBe(200);
      // a write through the proxy is audited under the admin's email even with no users row
      await pool.query('DELETE FROM users WHERE email = $1', [ADMIN]);
      const target = await user();
      const r = await app.inject({ method: 'POST', url: `/v1/admin/users/${target.id}/credits`, headers: { 'content-type': 'application/json', ...ok }, payload: JSON.stringify({ amount: 1, reason: 'proxy' }) });
      expect(r.statusCode).toBeLessThan(300);
      expect((await pool.query(`SELECT 1 FROM admin_audit WHERE admin_email = $1`, [ADMIN])).rowCount).toBe(1);
      delete process.env.ADMIN_PROXY_TOKEN;
      expect((await go(ok)).statusCode).toBe(401);
    } finally { process.env.ADMIN_PROXY_TOKEN = PROXY; }
  });
});

describe('overview and users', () => {
  it('counts users, plans, jobs and unread reports', async () => {
    const a = await user('alice@example.com');
    await user('bob@example.com');
    await as('POST', `/v1/admin/users/${a.id}/pass`, { plan: 'pro', days: 5 });
    await job('Acme', 'Dev');
    await pool.query(`INSERT INTO app_feedback (user_id, kind, message, ip_hash) VALUES ($1, 'bug', 'hi', 'h')`, [a.id]);
    const jobs = await jobCounts(); // also lets the other cached counts (embeddings) land
    let o = (await as('GET', '/v1/admin/overview')).json();
    expect(o.users).toMatchObject({ total: 3, signups_24h: 3, signups_7d: 3, by_plan: { free: 2, basic: 0, pro: 1 } }); // basic: always 0, for older admin webs
    expect(o.active_passes).toBe(1);
    expect(o).not.toHaveProperty('early_joiner'); // the early-joiner offer is gone
    expect(jobs).toEqual({ total: 1, active: 1, visible: 1 });
    // CI's Postgres has no pgvector; the counts only exist where the extension does.
    expect(typeof o.embeddings.enabled).toBe('boolean');
    if (o.embeddings.enabled) expect(o.embeddings.needed).toBe(1);
    expect(o.reports_unread).toBe(1);
    expect((await as('POST', '/v1/admin/reports/seen')).statusCode).toBe(200);
    o = (await as('GET', '/v1/admin/overview')).json();
    expect(o.reports_unread).toBe(0);
  });

  it('searches by email prefix and shows a detail without private content', async () => {
    const a = await user('alice@example.com');
    await user('albert@example.com');
    await user('bob@example.com');
    expect((await as('GET', '/v1/admin/users?q=al')).json().items.map((u: any) => u.email).sort()).toEqual(['albert@example.com', 'alice@example.com']);
    expect((await as('GET', '/v1/admin/users?q=%25')).json().items).toEqual([]); // LIKE wildcards are escaped
    expect((await as('GET', '/v1/admin/users?limit=1')).json().items).toHaveLength(1);
    expect((await as('GET', '/v1/admin/users?before=nope')).statusCode).toBe(400);
    await pool.query(`INSERT INTO resumes (user_id, filename, content_type, size, sha256, storage_key, text) VALUES ($1, 'cv.pdf', 'application/pdf', 1, 'x', 'k', 'SECRET TEXT')`, [a.id]);
    const res = await as('GET', `/v1/admin/users/${a.id}`);
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d).toMatchObject({ user: { email: 'alice@example.com', is_admin: false }, resumes: 1, subscription: { plan: 'free' } });
    expect(d.usage.credits).toMatchObject({ used: 0, limit: 10 });
    expect(res.body).not.toContain('SECRET TEXT');
    expect((await as('GET', `/v1/admin/users/${crypto.randomUUID()}`)).statusCode).toBe(404);
  });
});

describe('user actions', () => {
  it('grants bonus credits and audits them', async () => {
    const a = await user();
    expect((await as('POST', `/v1/admin/users/${a.id}/credits`, { amount: 0.1, reason: 'x' })).statusCode).toBe(400);
    expect((await as('POST', `/v1/admin/users/${a.id}/credits`, { amount: 5, reason: '  ' })).statusCode).toBe(400);
    const res = await as('POST', `/v1/admin/users/${a.id}/credits`, { amount: 12.5, reason: 'apology' });
    expect(res.statusCode).toBe(200);
    expect(res.json().usage.credits.bonus).toBe(12.5);
    expect((await pool.query('SELECT reason FROM ai_bonus_credits WHERE user_id = $1', [a.id])).rows[0].reason).toBe('admin: apology');
    const log = (await as('GET', '/v1/admin/audit')).json().items;
    expect(log[0]).toMatchObject({ admin_email: ADMIN, action: 'grant_credits', target: a.id, detail: { amount: 12.5, reason: 'apology' } });
  });

  it('grants a pass the plan logic honours, extends it, and leaves reconcile alone', async () => {
    const a = await user();
    // 'basic' is what admin web builds before 0067 send: it is Pro, like no plan at all.
    const first = await as('POST', `/v1/admin/users/${a.id}/pass`, { plan: 'basic', days: 10 });
    expect(first.json().subscription).toMatchObject({ plan: 'pro', status: 'active', provider: 'admin', once: true });
    const end1 = new Date(first.json().subscription.currentPeriodEnd).getTime();
    const second = await as('POST', `/v1/admin/users/${a.id}/pass`, { plan: 'basic', days: 5 });
    expect(new Date(second.json().subscription.currentPeriodEnd).getTime() - end1).toBe(5 * 86_400_000);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM subscriptions WHERE user_id = $1', [a.id])).rows[0].n).toBe(1);
    const d = (await as('GET', `/v1/admin/users/${a.id}`)).json();
    expect(d.usage.credits.limit).toBe(200); // a new pass is sold with CREDITS_PRO
    const third = (await as('POST', `/v1/admin/users/${a.id}/pass`, { days: 3 })).json().subscription;
    expect(third).toMatchObject({ plan: 'pro' });
    expect(new Date(third.currentPeriodEnd).getTime() - end1).toBe(8 * 86_400_000); // one pass, extended again
    expect((await pool.query('SELECT plan FROM subscriptions WHERE user_id = $1', [a.id])).rows).toEqual([{ plan: 'pro' }]);
    // A grant after a live paid period starts when that ends.
    const b = await user();
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end, once)
       VALUES ($1, 'razorpay', 'order_x', 'pro', 'active', 'month', 'INR', 299, now() + interval '20 days', TRUE)`, [b.id]
    );
    const stacked = (await as('POST', `/v1/admin/users/${b.id}/pass`, { plan: 'pro', days: 5 })).json().subscription;
    expect(Math.round((new Date(stacked.currentPeriodEnd).getTime() - Date.now()) / 86_400_000)).toBe(25);
    expect((await as('POST', `/v1/admin/users/${a.id}/pass`, { plan: 'gold', days: 3 })).statusCode).toBe(400);
    expect((await as('POST', `/v1/admin/users/${a.id}/pass`, { plan: 'pro', days: 0 })).statusCode).toBe(400);
    const { reconcileSubscriptions } = await import('../src/saas/billing');
    expect(await reconcileSubscriptions()).toMatchObject({ checked: 0 });
    const pay = (await as('GET', '/v1/admin/payments')).json();
    expect(pay.subscriptions).toHaveLength(3);
    expect(pay.subscriptions.filter((s: any) => s.email === a.email)).toHaveLength(1);
    expect(pay.subscriptions[0]).toMatchObject({ provider: 'admin', email: b.email });
  });

  it('deletes an account only with the typed email, never an admin', async () => {
    const a = await user('victim@example.com');
    expect((await as('DELETE', `/v1/admin/users/${a.id}`, { confirm: 'nope@example.com' })).statusCode).toBe(400);
    expect((await as('DELETE', `/v1/admin/users/${a.id}`, {})).statusCode).toBe(400);
    const other = await user('other-admin@example.com');
    expect((await as('DELETE', `/v1/admin/users/${other.id}`, { confirm: other.email })).statusCode).toBe(400);
    expect((await as('DELETE', `/v1/admin/users/${a.id}`, { confirm: ' Victim@Example.com ' })).statusCode).toBe(204);
    const row = (await pool.query('SELECT deleted_at, email FROM users WHERE id = $1', [a.id])).rows[0];
    expect(row.deleted_at).not.toBeNull();
    expect(row.email).toMatch(/^deleted\+/);
    expect((await pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [a.id])).rowCount).toBe(0);
    expect((await as('GET', '/v1/admin/audit')).json().items[0]).toMatchObject({ action: 'delete_user', detail: { email: 'victim@example.com' } });
  });
});

describe('jobs', () => {
  it('looks a job up by id or URL, hides, unhides and deletes it', async () => {
    const j = await job('Acme', 'Dev', 'https://Jobs.Example.com/x/1?utm_source=a');
    const byId = (await as('GET', `/v1/admin/jobs/${j.id}`)).json().job;
    expect(byId).toMatchObject({ company: 'Acme', hidden_reason: null, reports: 0 });
    const byUrl = await as('GET', `/v1/admin/jobs/${encodeURIComponent('https://jobs.example.com/x/1/')}`);
    expect(byUrl.json().job.id).toBe(j.id);
    expect((await as('GET', '/v1/admin/jobs/not-a-thing')).statusCode).toBe(400);
    expect((await as('GET', `/v1/admin/jobs/${crypto.randomUUID()}`)).statusCode).toBe(404);

    expect((await as('POST', `/v1/admin/jobs/${j.id}/hide`, { reason: '' })).statusCode).toBe(400);
    const hidden = (await as('POST', `/v1/admin/jobs/${j.id}/hide`, { reason: 'scam' })).json().job;
    expect(hidden).toMatchObject({ hidden_reason: 'admin', hidden_note: 'scam' });
    expect((await jobCounts()).visible).toBe(0);
    expect((await as('POST', `/v1/admin/jobs/${j.id}/unhide`)).json().job.hidden_reason).toBeNull();
    expect((await as('DELETE', `/v1/admin/jobs/${j.id}`)).statusCode).toBe(204);
    expect((await as('GET', `/v1/admin/jobs/${j.id}`)).statusCode).toBe(404);
    expect((await as('GET', '/v1/admin/audit')).json().items.map((i: any) => i.action)).toEqual(['delete_job', 'unhide_job', 'hide_job']);
  });

  it('previews and then hides a company in bulk, case-insensitively, and can undo', async () => {
    await job('Acme Corp', 'A'); await job('ACME corp ', 'B'); await job('Other', 'C');
    const dry = (await as('POST', '/v1/admin/companies/hide', { company: 'acme corp', reason: 'staffing', dry_run: true })).json();
    expect(dry).toMatchObject({ dry_run: true, count: 2 });
    expect(dry.sample).toHaveLength(2);
    expect((await jobCounts()).visible).toBe(3);
    const done = (await as('POST', '/v1/admin/companies/hide', { company: 'acme corp', reason: 'staffing' })).json();
    expect(done).toEqual({ dry_run: false, count: 2 });
    expect((await jobCounts()).visible).toBe(1);
    expect((await as('POST', '/v1/admin/companies/hide', { company: 'acme corp', reason: 'staffing', dry_run: true })).json().count).toBe(0);
    expect((await as('POST', '/v1/admin/companies/unhide', { company: 'Acme Corp' })).json().count).toBe(2);
    expect((await jobCounts()).visible).toBe(3);
  });
});

describe('tasks', () => {
  it('runs embed, digest and match with a summary, and records them', async () => {
    const embed = await as('POST', '/v1/admin/run/embed');
    expect(embed.statusCode).toBe(200);
    expect(embed.json()).toMatchObject({ task: 'embed', summary: { vector: expect.any(Boolean) } });
    const digest = await as('POST', '/v1/admin/run/digest');
    expect(digest.statusCode).toBe(200);
    expect(digest.json().task).toBe('digest');
    const match = await as('POST', '/v1/admin/run/match');
    expect(match.json().summary).toEqual({ status: 'started' });
    await lastMatchRun;
    expect((await as('POST', '/v1/admin/run/nope')).statusCode).toBe(404);
    expect((await as('GET', '/v1/admin/audit?limit=2')).json().items.map((i: any) => i.action)).toEqual(['run_match', 'run_digest']);
  });
});
