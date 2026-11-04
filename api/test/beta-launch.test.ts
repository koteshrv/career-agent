import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { lastMatchRun } from '../src/saas/matching';

/** Free-beta switches: EMBED_COUNTRIES, EMBED_BUDGET_EXEMPT, MATCH_ALL_USERS/MATCH_DAILY_FREE, POST /v1/feedback, GET /v1/admin/reports. */
const { rows: ext } = await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`);
const HAS_VECTOR = ext.length > 0;
const ORIGIN = 'http://localhost:5173';
const CRON = { 'x-cron-token': 'cron-secret' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let embedCalls: string[][] = [];
let scored: string[][] = [];
function stubFetch() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith(':batchEmbedContents')) {
      const texts = body.requests.map((r: any) => r.content.parts[0].text);
      embedCalls.push(texts);
      return Response.json({ embeddings: texts.map(() => ({ values: Array(768).fill(0.1) })) });
    }
    const jobs = JSON.parse(body.contents[0].parts[0].text.match(/Jobs:\n<data>(.*?)<\/data>/s)![1]);
    scored.push(jobs.map((j: any) => j.id));
    const out = { results: jobs.map((j: any) => ({ id: j.id, score: 80, verdict: 'PASS', reason: 'Fits', matches: [], gaps: [] })) };
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
  });
}

async function signIn(email?: string, plan?: 'pro'): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [
    email ?? `u${randomBytes(6).toString('hex')}@example.com`,
  ]);
  const id = rows[0].id;
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), id]);
  if (plan) {
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end)
       VALUES ($1, 'razorpay', $2, 'pro', 'active', 'month', 'INR', 299, NOW() + INTERVAL '20 days')`, [id, `sub_${id}`]);
  }
  return { id, cookie: `ca_session=${token}` };
}
async function seedJob(fields: Record<string, unknown> = {}): Promise<string> {
  const id = crypto.randomUUID();
  const row: Record<string, unknown> = {
    id, job_fingerprint: computeJobFingerprint(`https://boards.greenhouse.io/seed/${id}`), company: 'Seed Co',
    title: 'Software Engineer', url: `https://boards.greenhouse.io/seed/${id}`, ...fields,
  };
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return id;
}
const json = (url: string, method: string, payload: object | undefined, headers: Record<string, string> = {}) =>
  app.inject({ method: method as any, url, payload: payload && JSON.stringify(payload), headers: { 'content-type': 'application/json', ...headers } });
const putProfile = (cookie: string, p: object) => json('/v1/profile', 'PUT', p, { origin: ORIGIN, cookie });
const rawCron = (what: 'match' | 'embed') => app.inject({ method: 'POST', url: `/v1/cron/${what}`, headers: CRON });
/** POST /v1/cron/match answers 202 and works in the background: wait for that run and return its counts as json(). */
const cron = async (what: 'match' | 'embed') => {
  const res = await rawCron(what);
  if (what !== 'match') return res;
  const result = await lastMatchRun;
  return { statusCode: res.statusCode, json: () => result };
};
const n = async (sql: string) => Number((await pool.query(sql)).rows[0].n);

beforeAll(async () => {
  await app.ready();
  config.cronToken = 'cron-secret';
  process.env.GEMINI_API_KEY = 'test-only-not-a-key';
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, subscriptions, jobs, ai_requests CASCADE');
  const counters = await redis.keys('ratelimit:*');
  if (counters.length > 0) await redis.del(...counters);
  for (const k of ['EMBED_COUNTRIES', 'EMBED_BUDGET_EXEMPT', 'MATCH_ALL_USERS', 'MATCH_DAILY_FREE', 'ADMIN_EMAILS', 'AI_DAILY_BUDGET_USD', 'EMBED_DAILY_MAX', 'MATCH_MAX_PER_COMPANY']) delete process.env[k];
  embedCalls = [];
  scored = [];
  stubFetch();
});

describe.runIf(HAS_VECTOR)('embedding scope', () => {
  it('embeds only active, unflagged jobs in EMBED_COUNTRIES, keeps profiles for all, and prunes jobs that leave', async () => {
    process.env.EMBED_COUNTRIES = 'in, us';
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Engineer'], skills: ['Go'] });
    const inJob = await seedJob({ title: 'In', country_code: 'IN' });
    const usJob = await seedJob({ title: 'Us', country_code: 'US' });
    await seedJob({ title: 'De', country_code: 'DE' });
    await seedJob({ title: 'Pune null', country_code: null, location: 'Pune, Maharashtra' });
    await seedJob({ title: 'Paris null', country_code: null, location: 'Paris' });
    await seedJob({ title: 'Flagged', country_code: 'IN', is_flagged: true });
    expect((await cron('embed')).json()).toMatchObject({ profiles: 1, jobs: 3, pruned: 0 });
    expect(embedCalls.flat().some((t) => t.includes('title: De') || t.includes('Paris') || t.includes('Flagged'))).toBe(false);

    // Narrowing the scope, flagging and expiring remove embeddings.
    process.env.EMBED_COUNTRIES = 'IN';
    await pool.query(`UPDATE jobs SET is_flagged = true WHERE id = $1`, [inJob]);
    expect((await cron('embed')).json()).toMatchObject({ jobs: 0, pruned: 2 }); // inJob (flagged) and usJob; Pune (no country) stays
    expect(await n(`SELECT COUNT(*) AS n FROM job_embeddings WHERE job_id = '${usJob}'`)).toBe(0);
    expect(await n(`SELECT COUNT(*) AS n FROM job_embeddings`)).toBe(1);
  });

  it('EMBED_BUDGET_EXEMPT keeps embedding past the budget and logs no cost', async () => {
    for (let i = 0; i < 3; i++) await seedJob({ title: `E${i}`, raw_description: 'x'.repeat(400) });
    process.env.AI_DAILY_BUDGET_USD = '0.000001';
    await pool.query(`INSERT INTO ai_requests (id, feature, model, credits, cost_usd, status) VALUES (gen_random_uuid(), 'x', 'm', 0, 5, 'ok')`);
    expect((await cron('embed')).json()).toMatchObject({ jobs: 0 }); // paused
    process.env.EMBED_BUDGET_EXEMPT = 'true';
    expect((await cron('embed')).json()).toMatchObject({ jobs: 3 });
    expect(await n(`SELECT COUNT(*) AS n FROM ai_requests WHERE feature = 'embed' AND cost_usd IS NOT NULL`)).toBe(0);
    expect(await n(`SELECT COUNT(*) AS n FROM ai_requests WHERE feature = 'embed' AND status = 'ok'`)).toBe(1);
  });
});

describe('MATCH_ALL_USERS', () => {
  const setup = async () => {
    process.env.MATCH_MAX_PER_COMPANY = '100'; // one seed company: the per-company cap now applies to every path, not what this tests
    const free = await signIn();
    const pro = await signIn(undefined, 'pro');
    for (const u of [free, pro]) await putProfile(u.cookie, { target_roles: ['Engineer'], skills: ['Go'], country: 'IN' });
    for (let i = 0; i < 25; i++) await seedJob({ title: `Engineer ${i}`, country_code: 'IN' });
    await seedJob({ title: 'Engineer US', country_code: 'US' });
    await seedJob({ title: 'Engineer flagged', country_code: 'IN', is_flagged: true });
    return { free, pro };
  };

  it('is Pro-only by default', async () => {
    const { free } = await setup();
    expect((await cron('match')).json()).toMatchObject({ users: 1 });
    expect(await n(`SELECT COUNT(*) AS n FROM user_job_scores WHERE user_id = '${free.id}'`)).toBe(0);
  });

  it('serves free users up to MATCH_DAILY_FREE a day, with hard filters, and leaves Pro on its own limits', async () => {
    process.env.MATCH_ALL_USERS = 'true';
    const { free, pro } = await setup();
    expect((await cron('match')).json()).toMatchObject({ users: 2, scored: 15 + 26 - 1 });
    expect(await n(`SELECT COUNT(*) AS n FROM user_job_scores WHERE user_id = '${free.id}'`)).toBe(15); // MATCH_DAILY_FREE default
    expect(await n(`SELECT COUNT(*) AS n FROM user_job_scores WHERE user_id = '${pro.id}'`)).toBe(25); // not US, not flagged
    expect(await n(`SELECT COUNT(*) AS n FROM user_job_scores s JOIN jobs j ON j.id = s.job_id WHERE j.title IN ('Engineer US', 'Engineer flagged')`)).toBe(0);
    // Same day, run again: the free user is done, no new model call for them.
    scored = [];
    await cron('match');
    expect(await n(`SELECT COUNT(*) AS n FROM user_job_scores WHERE user_id = '${free.id}'`)).toBe(15);
    process.env.MATCH_DAILY_FREE = '20';
    await cron('match');
    expect(await n(`SELECT COUNT(*) AS n FROM user_job_scores WHERE user_id = '${free.id}'`)).toBe(20);
  });

  it('GET /v1/matches and /candidates are open to free users', async () => {
    const { free } = await setup();
    expect((await app.inject({ method: 'GET', url: '/v1/matches', headers: { cookie: free.cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/matches/candidates', headers: { cookie: free.cookie } })).statusCode).toBe(200);
  });
});

describe('POST /v1/feedback', () => {
  const send = (payload: object, headers: Record<string, string> = { origin: ORIGIN }) => json('/v1/feedback', 'POST', payload, headers);

  const asUser = async (email?: string) => ({ origin: ORIGIN, cookie: (await signIn(email)).cookie });

  it('needs an account: 401 signed out, 201 {ok:true} and stored with the user when signed in', async () => {
    const jobId = await seedJob();
    expect((await send({ kind: 'bug', message: 'Broken' })).statusCode).toBe(401);
    const u = await signIn('me@example.com');
    const res = await send({ kind: 'job', message: ' Dead link ', job_id: jobId, page_url: 'https://x.test/j/1' }, { origin: ORIGIN, cookie: u.cookie });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true });
    const { rows } = await pool.query('SELECT * FROM app_feedback ORDER BY created_at');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: u.id, kind: 'job', message: 'Dead link', job_id: jobId, page_url: 'https://x.test/j/1' });
    expect(rows[0].ip_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('validates the body and ignores an unknown job id', async () => {
    const h = await asUser();
    for (const bad of [{ kind: 'nope', message: 'x' }, { kind: 'bug', message: '' }, { kind: 'bug', message: '   ' }, { kind: 'bug' },
      { kind: 'bug', message: 'x'.repeat(4001) }, { kind: 'bug', message: 'x', job_id: 'abc' },
      { kind: 'bug', message: 'x', page_url: 'u'.repeat(2049) }]) {
      expect((await send(bad, h)).statusCode, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect((await send({ kind: 'bug', message: 'ok', job_id: crypto.randomUUID() }, h)).statusCode).toBe(201);
    expect((await pool.query('SELECT job_id FROM app_feedback')).rows[0].job_id).toBeNull();
  });

  it('follows the CSRF rules and rate-limits per client', async () => {
    const h = await asUser();
    expect((await send({ kind: 'bug', message: 'x' }, { cookie: h.cookie })).statusCode).toBe(403);
    expect((await send({ kind: 'bug', message: 'x' }, { origin: 'https://evil.test', cookie: h.cookie })).statusCode).toBe(403);
    for (let i = 0; i < 10; i++) expect((await send({ kind: 'idea', message: `m${i}` }, h)).statusCode).toBe(201);
    const res = await send({ kind: 'idea', message: 'm10' }, h);
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe('rate_limited');
  });
});

describe('GET /v1/admin/reports', () => {
  const PX = { 'x-admin-proxy-token': 'proxy-secret-for-tests', 'x-admin-proxy-email': 'owner@example.com' };
  const list = (headers: Record<string, string> = {}, q = '') => app.inject({ method: 'GET', url: `/v1/admin/reports${q}`, headers });

  it('is for the dashboard proxy only (never a session cookie)', async () => {
    process.env.ADMIN_PROXY_TOKEN = 'proxy-secret-for-tests';
    process.env.ADMIN_EMAILS = 'x@y.z, Owner@Example.com';
    const u = await signIn('owner@example.com');
    expect((await list()).statusCode).toBe(401);
    expect((await list({ cookie: u.cookie })).statusCode).toBe(401);
    expect((await list(PX)).statusCode).toBe(200);
  });

  it('merges feedback and job reports newest first and pages by before', async () => {
    process.env.ADMIN_PROXY_TOKEN = 'proxy-secret-for-tests';
    const owner = await signIn('owner@example.com');
    process.env.ADMIN_EMAILS = 'owner@example.com';
    const jobId = await seedJob({ title: 'Staff Go', company: 'Acme' });
    await pool.query(`INSERT INTO job_reports (job_id, reporter_ip_hash, reason, details, created_at) VALUES ($1, 'h1', 'dead_link', 'gone', now() - interval '2 hours')`, [jobId]);
    await pool.query(`INSERT INTO app_feedback (user_id, kind, message, page_url, job_id, ip_hash, created_at) VALUES ($1, 'bug', 'It broke', '/feed', $2, 'h2', now() - interval '1 hour')`, [owner.id, jobId]);
    await pool.query(`INSERT INTO app_feedback (kind, message, ip_hash, created_at) VALUES ('idea', 'More filters', 'h3', now())`);
    const items = (await list(PX)).json().items;
    expect(items.map((i: any) => [i.source, i.kind_or_reason])).toEqual([['feedback', 'idea'], ['feedback', 'bug'], ['job_report', 'dead_link']]);
    expect(items[0]).toMatchObject({ message: 'More filters', job: null, user_email: null, status: 'new' });
    expect(items[1]).toMatchObject({ message: 'It broke', page_url: '/feed', user_email: 'owner@example.com', job: { id: jobId, title: 'Staff Go', company: 'Acme' } });
    expect(items[2]).toMatchObject({ message: 'gone', page_url: null, user_email: null, job: { id: jobId } });
    const page = (await list(PX, `?limit=1&before=${encodeURIComponent(items[0].created_at)}`)).json().items;
    expect(page.map((i: any) => i.kind_or_reason)).toEqual(['bug']);
  });
});
