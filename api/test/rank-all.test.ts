import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { pool } from '../src/db';
import { redis } from '../src/redis';

const ORIGIN = 'http://localhost:5173';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function signIn(plan: 'free' | 'plus' | 'pro' = 'free'): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [
    `u${randomBytes(6).toString('hex')}@example.com`,
  ]);
  const id = rows[0].id;
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), id]);
  if (plan !== 'free') {
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end)
       VALUES ($1, 'razorpay', $2, $3, 'active', 'month', 'INR', 299, NOW() + INTERVAL '20 days')`,
      [id, `sub_${id}`, plan]
    );
  }
  return { id, cookie: `ca_session=${token}` };
}

const putProfile = (cookie: string | null, profile: object) =>
  app.inject({
    method: 'PUT',
    url: '/v1/profile',
    payload: JSON.stringify(profile),
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...(cookie ? { cookie } : {}) },
  });

const postRankAll = (cookie?: string, payload: object = {}) =>
  app.inject({
    method: 'POST',
    url: '/v1/matches/rank-all',
    payload: JSON.stringify(payload),
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...(cookie ? { cookie } : {}) },
  });

const getStatus = (cookie?: string) =>
  app.inject({
    method: 'GET',
    url: '/v1/matches/rank-all/status',
    headers: { ...(cookie ? { cookie } : {}) },
  });

const getCandidates = (cookie?: string, query = '') =>
  app.inject({
    method: 'GET',
    url: `/v1/matches/candidates${query ? `?${query}` : ''}`,
    headers: { ...(cookie ? { cookie } : {}) },
  });

async function seedJob(fields: Record<string, unknown> = {}): Promise<string> {
  const id = crypto.randomUUID();
  const row: Record<string, unknown> = {
    id,
    job_fingerprint: computeJobFingerprint(`https://boards.greenhouse.io/seed/${id}`),
    company: 'Seed Co',
    title: 'Software Engineer',
    url: `https://boards.greenhouse.io/seed/${id}`,
    ...fields,
  };
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return id;
}

describe('POST /v1/matches/rank-all and GET /v1/matches/rank-all/status', () => {
  beforeEach(async () => {
    await redis.flushdb().catch(() => undefined);
  });

  it('requires session auth', async () => {
    const r1 = await postRankAll();
    expect(r1.statusCode).toBe(401);
    const r2 = await getStatus();
    expect(r2.statusCode).toBe(401);
  });

  it('free tier gets 403 upgrade_required', async () => {
    const freeUser = await signIn('free');
    await putProfile(freeUser.cookie, { skills: ['Rust'] });

    const rPost = await postRankAll(freeUser.cookie);
    expect(rPost.statusCode).toBe(403);
    expect(rPost.json()).toMatchObject({ code: 'upgrade_required' });

    const rGet = await getStatus(freeUser.cookie);
    expect(rGet.statusCode).toBe(403);
    expect(rGet.json()).toMatchObject({ code: 'upgrade_required' });
  });

  it('plus tier gets 403 upgrade_required', async () => {
    const u = await signIn('plus');
    const r = await postRankAll(u.cookie);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ code: 'upgrade_required' });
  });

  it('pro user can trigger build and poll status', async () => {
    const plusUser = await signIn('pro');
    await putProfile(plusUser.cookie, { skills: ['Rust', 'Postgres'], target_roles: ['Backend Engineer'], min_score: 60 });

    // Seed matching jobs
    await seedJob({
      title: 'Backend Engineer',
      company: 'RustCorp',
      structured_metadata: { required_skills: ['Rust'] },
    });

    // Initial status before any build
    const rInitial = await getStatus(plusUser.cookie);
    expect(rInitial.statusCode).toBe(200);
    expect(rInitial.json()).toMatchObject({ state: 'idle', depth: 3000 });

    // Trigger rank-all
    const rStart = await postRankAll(plusUser.cookie);
    expect(rStart.statusCode).toBe(202);
    expect(rStart.json()).toMatchObject({
      state: 'running',
      depth: 3000,
      progress: { scanned: 0, total_estimate: null },
    });

    // Wait for background worker to complete
    let ready = false;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const s = (await getStatus(plusUser.cookie)).json();
      if (s.state === 'ready') {
        ready = true;
        expect(s.ranked).toBeGreaterThanOrEqual(1);
        expect(s.finished_at).toBeTruthy();
        expect(s.progress).toBeTruthy();
        expect(s.progress.scanned).toBeGreaterThanOrEqual(1);
        break;
      }
    }
    expect(ready).toBe(true);

    // Now feed serves with mode exact
    const rCand = await getCandidates(plusUser.cookie);
    expect(rCand.statusCode).toBe(200);
    expect(rCand.json().mode).toBe('exact');

    // But with below_min requested, falls through to stage 1 shape without error
    const rBelow = await getCandidates(plusUser.cookie, 'below_min=5');
    expect(rBelow.statusCode).toBe(200);
    expect(rBelow.json()).toHaveProperty('candidates');
  });

  it('enforces user lock: 409 conflict when build already running', async () => {
    const proUser = await signIn('pro');
    await putProfile(proUser.cookie, {});

    // Set user lock in Redis
    await redis.set(`rank_all:user_lock:${proUser.id}`, '1', 'EX', 60);

    const res = await postRankAll(proUser.cookie);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'conflict' });
  });

  it('enforces global concurrency 1: 429 when global builder is busy', async () => {
    const proUser = await signIn('pro');
    await putProfile(proUser.cookie, {});

    // Set global lock in Redis
    await redis.set('rank_all:global_lock', 'other-user', 'EX', 60);

    const res = await postRankAll(proUser.cookie);
    expect(res.statusCode).toBe(429);
    expect(res.json().error).toContain('busy, try again in a minute');
  });

  it('enforces per-user daily cooldown (RANK_ALL_DAILY)', async () => {
    process.env.RANK_ALL_DAILY = '2';
    const proUser = await signIn('pro');
    await putProfile(proUser.cookie, {});

    // Fill daily usage with 2 builds
    const key = `rank_all:daily:${proUser.id}`;
    const now = Date.now();
    await redis.zadd(key, now - 1000, `${now - 1000}`, now, `${now}`);

    const res = await postRankAll(proUser.cookie);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'daily_limit' });
  });
});
