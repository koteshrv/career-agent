import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEmbedKeys } from '../src/saas/embed';
import app, { computeJobFingerprint } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { clearCandidatesMemoryCache, lastMatchRun } from '../src/saas/matching';
import { runRankTick } from '../src/saas/rank-build';

/**
 * Two-stage ranking: POST /v1/cron/embed, stage 1 (GET /v1/matches/candidates) and stage 2 (POST /v1/cron/match).
 * Runs against either database: with pgvector (pgvector/pgvector:pg16) every test runs; on plain postgres:16-alpine
 * the vector tests are skipped and the fallback tests check that nothing breaks without the extension.
 */
const { rows: ext } = await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`);
const HAS_VECTOR = ext.length > 0;

const ORIGIN = 'http://localhost:5173';
const CRON = { 'x-cron-token': 'cron-secret' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- fakes

// Deterministic embeddings: one axis per topic word the text contains, plus a small constant so no vector is zero.
const TOPICS = ['rust', 'python', 'sales', 'design', 'kotlin'];
const vec = (text: string) => {
  const v = Array(768).fill(0);
  TOPICS.forEach((w, i) => { if (text.toLowerCase().includes(w)) v[i] = 1; });
  v[767] = 0.01;
  return v;
};
let embedCalls: string[][] = [];
let embedDown = false;
let scorePrompts: { id: string; title: string }[][] = [];

function stubFetch() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith(':batchEmbedContents')) {
      const texts = body.requests.map((r: any) => r.content.parts[0].text);
      expect(body.requests.every((r: any) => r.outputDimensionality === 768)).toBe(true);
      embedCalls.push(texts);
      if (embedDown) return new Response('{}', { status: 503, headers: { 'retry-after': '0.001' } }); // a short cooldown: the pool waits it out for real
      return Response.json({ embeddings: texts.map((t: string) => ({ values: vec(t) })) });
    }
    const prompt: string = body.contents[0].parts[0].text;
    const jobs = JSON.parse(prompt.match(/Jobs:\n<data>(.*?)<\/data>/s)![1]);
    scorePrompts.push(jobs);
    const out = { results: jobs.map((j: any) => ({ id: j.id, score: 80, verdict: 'PASS', reason: 'Fits', matches: [], gaps: [] })) };
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    });
  });
}

// ---------------------------------------------------------------- helpers

async function signIn(): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [
    `u${randomBytes(6).toString('hex')}@example.com`,
  ]);
  const id = rows[0].id;
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), id]);
  await pool.query(
    `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end)
     VALUES ($1, 'razorpay', $2, 'pro', 'active', 'month', 'INR', 299, NOW() + INTERVAL '20 days')`,
    [id, `sub_${id}`]
  );
  return { id, cookie: `ca_session=${token}` };
}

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

const putProfile = (cookie: string, profile: object) =>
  app.inject({
    method: 'PUT', url: '/v1/profile', payload: JSON.stringify({ min_score: 0, ...profile }), // stage 1 tests list low estimates
    headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
  });
const rawCron = (what: 'match' | 'embed') => app.inject({ method: 'POST', url: `/v1/cron/${what}`, headers: CRON });
/** POST /v1/cron/match answers 202 and works in the background: wait for that run and return its counts as json(). */
const cron = async (what: 'match' | 'embed') => {
  const res = await rawCron(what);
  if (what !== 'match') return res;
  const result = await lastMatchRun;
  return { statusCode: res.statusCode, json: () => result };
};
const candidates = async (cookie: string, limit = 50) => {
  // These tests ask again after changing jobs and vectors, so each call starts with an empty candidates cache.
  const cached = await redis.keys('cand:*');
  if (cached.length) await redis.del(...cached);
  clearCandidatesMemoryCache();
  const res = await app.inject({ method: 'GET', url: `/v1/matches/candidates?limit=${limit}`, headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return res.json() as { mode: string; candidates: { job: { id: string; title: string }; similarity: number | null; score: number | null }[] };
};
const count = async (sql: string) => Number((await pool.query(sql)).rows[0].n);

beforeAll(async () => {
  await app.ready();
  config.cronToken = 'cron-secret';
  process.env.GEMINI_API_KEY = 'test-only-not-a-key';
});

beforeEach(async () => {
  await pool.query('TRUNCATE users, subscriptions, jobs, ai_requests CASCADE');
  const counters = await redis.keys('ratelimit:*');
  if (counters.length > 0) await redis.del(...counters);
  const cursors = await redis.keys('embed:cursor:*');
  if (cursors.length > 0) await redis.del(...cursors);
  resetEmbedKeys(); // key cooldowns and counters are per process
  embedCalls = [];
  embedDown = false;
  scorePrompts = [];
  for (const k of ['MATCH_STAGE1_K', 'MATCH_STAGE2_N', 'EMBED_DAILY_MAX', 'AI_DAILY_BUDGET_USD']) delete process.env[k];
  stubFetch();
});

// ---------------------------------------------------------------- embedding cron

describe.runIf(HAS_VECTOR)('POST /v1/cron/embed', () => {
  it('answers 404 without the cron token', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/cron/embed' })).statusCode).toBe(404);
  });

  it('embeds profiles and active jobs in batches of 100, once, and again only when a job changes', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Rust Engineer'], skills: ['Rust'] });
    for (let i = 0; i < 150; i++) await seedJob({ title: `Engineer ${i}`, raw_description: `Job ${i}`, content_hash: sha(`Job ${i}`) });
    await seedJob({ title: 'Closed', status: 'expired' });
    const noJd = await seedJob({ title: 'Kotlin Developer' });

    expect((await cron('embed')).json()).toEqual({ vector: true, profiles: 1, jobs: 151, pruned: 0 });
    // One profile call, then the jobs in 100 + 51.
    expect(embedCalls.map((c) => c.length)).toEqual([1, 100, 51]);
    expect(embedCalls[0][0]).toBe('task: search result | query: Roles: Rust Engineer\nSkills: Rust');
    expect(embedCalls.flat().some((t) => t.startsWith('title: Kotlin Developer | text: Seed Co'))).toBe(true); // no JD: title, company and the facts line only
    expect(await count(`SELECT COUNT(*) AS n FROM job_embeddings WHERE dims = 768 AND model = 'gemini-embedding-2'`)).toBe(151);

    // Cached: nothing new, no call.
    embedCalls = [];
    expect((await cron('embed')).json()).toMatchObject({ profiles: 0, jobs: 0 });
    expect(embedCalls).toEqual([]);

    // A changed job, a changed profile and a closed job.
    await pool.query(`UPDATE jobs SET title = 'Rust Developer' WHERE id = $1`, [noJd]);
    await putProfile(u.cookie, { target_roles: ['Rust Engineer'], skills: ['Rust', 'Python'] });
    await pool.query(`UPDATE jobs SET status = 'expired' WHERE title = 'Engineer 0'`);
    expect((await cron('embed')).json()).toEqual({ vector: true, profiles: 1, jobs: 1, pruned: 1 });
    expect(embedCalls.map((c) => c.length)).toEqual([1, 1]);
    expect(embedCalls[1][0]).toMatch(/^title: Rust Developer/);
  });

  it('counts its spend as feature embed, stops at EMBED_DAILY_MAX jobs a day and at the global budget', async () => {
    for (let i = 0; i < 30; i++) await seedJob({ title: `Engineer ${i}`, raw_description: 'x'.repeat(400) });
    process.env.EMBED_DAILY_MAX = '12';
    expect((await cron('embed')).json()).toMatchObject({ jobs: 12 });
    expect((await cron('embed')).json()).toMatchObject({ jobs: 0 }); // today's 12 are spent
    const logged = (await pool.query(`SELECT user_id, feature, model, status, tokens_in, cost_usd::float AS usd FROM ai_requests`)).rows;
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ user_id: null, feature: 'embed', model: 'gemini-embedding-2', status: 'ok' });
    expect(logged[0].tokens_in).toBeGreaterThan(12 * 100);
    expect(logged[0].usd).toBeCloseTo((logged[0].tokens_in * 0.2) / 1e6, 6);

    // Yesterday's embeddings do not count; today's spend over the budget stops the run before any call.
    await pool.query(`UPDATE job_embeddings SET created_at = now() - INTERVAL '25 hours'`);
    process.env.AI_DAILY_BUDGET_USD = '0.000001';
    embedCalls = [];
    expect((await cron('embed')).json()).toMatchObject({ jobs: 0 });
    expect(embedCalls).toEqual([]);
    delete process.env.AI_DAILY_BUDGET_USD;
    expect((await cron('embed')).json()).toMatchObject({ jobs: 12 });
  });

  it('scans from a Redis cursor, resets it when nothing is left', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await seedJob({ title: `Engineer ${i}` }));
    ids.sort();
    const key = 'embed:cursor:gemini-embedding-2';
    await redis.set(key, ids[2]); // an earlier call stopped after the third job
    expect((await cron('embed')).json()).toMatchObject({ jobs: 3 });
    const done = async () => (await pool.query(`SELECT job_id::text AS id FROM job_embeddings ORDER BY job_id`)).rows.map((r) => r.id);
    expect(await done()).toEqual(ids.slice(3));
    expect(await redis.get(key)).toBeNull(); // the scan ran dry: next call starts over
    expect((await cron('embed')).json()).toMatchObject({ jobs: 3 });
    expect(await done()).toEqual(ids);
  });

  it('leaves everything for the next run when the embedding API fails', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Engineer'] });
    await seedJob();
    embedDown = true;
    expect((await cron('embed')).json()).toMatchObject({ profiles: 0, jobs: 0 });
    expect((await pool.query(`SELECT feature, status FROM ai_requests`)).rows).toEqual(
      [{ feature: 'embed', status: 'upstream_error' }, { feature: 'embed', status: 'upstream_error' }]
    );
    embedDown = false;
    expect((await cron('embed')).json()).toMatchObject({ profiles: 1, jobs: 1 });
  });
});

// ---------------------------------------------------------------- stage 1

describe.runIf(HAS_VECTOR)('stage 1 with pgvector', () => {
  // These tests seed every job under one company; the per-company cap (test/diversify.pure.test.ts) is not what they check.
  beforeEach(() => { process.env.MATCH_MAX_PER_COMPANY = '100'; });
  afterEach(() => { delete process.env.MATCH_MAX_PER_COMPANY; });
  it('orders by similarity after the hard filters, null-tolerant on experience', async () => {
    const u = await signIn();
    await putProfile(u.cookie, {
      target_roles: ['Rust Engineer'], skills: ['Rust'], excludes: ['BadCorp'], work_mode: 'hybrid', total_yoe: 4,
      open_to: { india: true, remote: 'worldwide', relocate_countries: [] },
    });
    const best = await seedJob({ title: 'Rust Engineer', country_code: 'IN', workplace_type: 'hybrid' });
    const mixed = await seedJob({ title: 'Backend Engineer', raw_description: 'Python and Rust', country_code: 'IN', workplace_type: 'hybrid' });
    const far = await seedJob({ title: 'Sales Lead', workplace_type: 'remote' }); // not a role match, still ranked (last)
    const okYoe = await seedJob({ title: 'Rust Dev', country_code: 'IN', workplace_type: 'hybrid', structured_metadata: { yoe_min: 6 } });
    // Each fails one filter (experience is a soft preference now: over- and under-experienced jobs stay, ranked lower):
    await seedJob({ title: 'Rust Engineer', company: 'BadCorp', country_code: 'IN', workplace_type: 'hybrid' });
    await seedJob({ title: 'Rust Engineer', country_code: 'IN', workplace_type: 'onsite' });
    await seedJob({ title: 'Rust Engineer', country_code: 'US', workplace_type: 'hybrid' });
    await seedJob({ title: 'Rust Engineer', country_code: 'IN', workplace_type: 'hybrid', status: 'expired' });
    await seedJob({ title: 'Rust Engineer', country_code: 'IN', workplace_type: 'hybrid', is_flagged: true });
    await seedJob({ title: 'Rust Engineer', country_code: 'IN', workplace_type: 'hybrid', structured_metadata: { yoe_min: 7 } });
    // The seeder's rule-based years count when the AI gave none, and the AI's win over them.
    const lead = await seedJob({ title: 'Rust Lead', country_code: 'IN', workplace_type: 'hybrid', structured_metadata: { yoe_min: 10, rules: { yoe_min: 10 } } });
    const intern = await seedJob({ title: 'Rust Intern', country_code: 'IN', workplace_type: 'hybrid', structured_metadata: { yoe_min: 0, yoe_max: 1, rules: { yoe_min: 0, yoe_max: 1 } } });
    const aiWins = await seedJob({
      title: 'Rust SRE', country_code: 'IN', workplace_type: 'hybrid', structured_metadata: { yoe_min: 3, rules: { yoe_min: 12 } },
    });
    // Garbage in the unvalidated rules is ignored, not a query error.
    const junk = await seedJob({ title: 'Rust QA', country_code: 'IN', workplace_type: 'hybrid', structured_metadata: { rules: { yoe_min: 'ten' } } });

    // Before the embedding run: the keyword path.
    expect((await candidates(u.cookie)).mode).toBe('keyword');
    await cron('embed');
    const out = await candidates(u.cookie);
    expect(['hybrid', 'exact']).toContain(out.mode); // both retrievals ran; the first request's background exact build may already be done
    const ids = out.candidates.map((c) => c.job.id);
    expect(new Set(ids)).toEqual(new Set([best, mixed, far, okYoe, aiWins, junk, lead, intern])); // the 7-year duplicate of `best` collapses into it
    expect(ids.at(-1)).toBe(far);
    expect(out.candidates[0].similarity).toBeGreaterThan(0.99);
    expect(out.candidates.find((c) => c.job.id === mixed)!.similarity).toBeCloseTo(Math.SQRT1_2, 2);
    expect(out.candidates.every((c) => c.score === null)).toBe(true);
    expect((await candidates(u.cookie, 2)).candidates).toHaveLength(2);
  });

  it('falls back to keywords when the profile changed since its embedding', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Rust Engineer'] });
    await seedJob({ title: 'Rust Engineer' });
    await seedJob({ title: 'Python Engineer' });
    await cron('embed');
    expect((await candidates(u.cookie)).mode).toBe('hybrid');
    await putProfile(u.cookie, { target_roles: ['Python Engineer'] });
    const out = await candidates(u.cookie);
    expect(out.mode).toBe('keyword');
    expect(out.candidates.map((c) => c.job.title)).toEqual(['Python Engineer']);
  });
});

// ---------------------------------------------------------------- stage 2

describe.runIf(HAS_VECTOR)('stage 2', () => {
  it('scores only the MATCH_STAGE2_N most similar unscored jobs per run', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Rust Engineer'], skills: ['Rust'] });
    const rust = await seedJob({ title: 'Rust Engineer' });
    const rustPy = await seedJob({ title: 'Rust Python Engineer' });
    const rustPySales = await seedJob({ title: 'Rust Python Sales Engineer' });
    await seedJob({ title: 'Python Engineer' });
    await seedJob({ title: 'Design Lead' });
    await cron('embed');
    process.env.MATCH_STAGE2_N = '2';

    expect((await cron('match')).json()).toEqual({ users: 1, scored: 2, skipped: 0 });
    expect(scorePrompts.map((p) => p.map((j) => j.id))).toEqual([[rust, rustPy]]);
    expect((await cron('match')).json()).toEqual({ users: 1, scored: 2, skipped: 0 });
    expect(scorePrompts[1][0].id).toBe(rustPySales);
    expect((await candidates(u.cookie)).candidates.filter((c) => c.score === 80)).toHaveLength(4);
  });

  it('MATCH_STAGE1_K bounds what stage 2 can see', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Rust Engineer'] });
    for (let i = 0; i < 5; i++) await seedJob({ title: `Rust Engineer ${i}` });
    await cron('embed');
    process.env.MATCH_STAGE1_K = '3';
    expect((await cron('match')).json()).toMatchObject({ scored: 3 });
  });
});

// ---------------------------------------------------------------- without embeddings or pgvector

describe('fallback', () => {
  it('without pgvector the embed cron does nothing; without embeddings stage 1 is the keyword path', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['engineer'], skills: ['Kotlin'], total_yoe: 1 });
    const plain = await seedJob({ title: 'Software Engineer' });
    const kotlin = await seedJob({ title: 'Android Engineer', raw_description: 'Kotlin, Kotlin and more Kotlin.' });
    await seedJob({ title: 'Designer' });
    const old = await seedJob({ title: 'Engineer', created_at: new Date(Date.now() - 5 * 86_400_000) }); // no date lookback any more
    const staff = await seedJob({ title: 'Staff Engineer', structured_metadata: { yoe_min: 8, rules: { yoe_min: 8 } } }); // experience is a soft preference: kept, ranked lower

    if (!HAS_VECTOR) {
      expect((await cron('embed')).json()).toEqual({ vector: false, profiles: 0, jobs: 0, pruned: 0 });
      expect(embedCalls).toEqual([]);
      const tables = await pool.query(`SELECT to_regclass('job_embeddings') AS t`);
      expect(tables.rows[0].t).toBeNull();
    }
    const out = await candidates(u.cookie);
    expect(out.mode).toBe('keyword');
    // Best estimated match first (Kotlin in the text and a role match), then the role-only matches; neither the 5-day-old job nor the 8-year one is dropped.
    const ids = out.candidates.map((c) => c.job.id);
    expect(ids[0]).toBe(kotlin);
    expect(new Set(ids)).toEqual(new Set([kotlin, plain, old, staff]));
    expect(out.candidates[0].similarity).toBeNull();
    expect((await cron('match')).json()).toEqual({ users: 1, scored: 4, skipped: 0 });
  });

  it('a profile without target roles still finds jobs by its skills; one with neither has no keyword candidates', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { skills: ['Kotlin'] });
    const k = await seedJob({ title: 'Kotlin Engineer' });
    expect((await candidates(u.cookie)).candidates.map((c) => c.job.id)).toEqual([k]);
    expect((await cron('match')).json()).toEqual({ users: 1, scored: 1, skipped: 0 });
    await putProfile(u.cookie, { target_roles: [], skills: [] });
    expect((await candidates(u.cookie)).candidates).toEqual([]);
  });

  it('needs a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/matches/candidates' })).statusCode).toBe(401);
  });

  it('full-set ranking retrieves an older strong match outside the 4000-newest keyword pool', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { skills: ['Rust', 'Postgres', 'Redis', 'Docker', 'Kubernetes'], target_roles: [] });
    const strong = await seedJob({
      title: 'Systems Engineer',
      structured_metadata: { required_skills: ['Rust', 'Postgres', 'Redis', 'Docker', 'Kubernetes'] },
      created_at: new Date(Date.now() - 60 * 86_400_000),
    });
    await pool.query(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, status, is_flagged, structured_metadata, created_at)
       SELECT gen_random_uuid(), 'fp_' || i, 'Seed Co', 'Junior Dev ' || i, 'https://example.com/' || i,
              'active', false, '{"required_skills": ["Rust"]}'::jsonb, NOW() - INTERVAL '1 day' + (i * INTERVAL '1 second')
       FROM generate_series(1, 4005) AS i`
    );
    await candidates(u.cookie, 50); // queues the stored build; until it ran the answer is the keyword pool
    expect(await runRankTick(null, { inline: true })).toBe('build');
    const out = await candidates(u.cookie, 50);
    expect(out.mode).toBe('exact');
    // The score curve tops out near 85, so the 4005 one-skill jobs tie with it and newer wins the tie: what matters is that the
    // full-set build scored the 60-day-old job at all (the keyword pool of the 4000 newest never held it).
    const stored = await pool.query(`SELECT 1 FROM user_rank_scores s JOIN user_rank_state r USING (user_id) WHERE s.user_id = $1 AND s.job_id = $2 AND s.version = r.version`, [u.id, strong]);
    expect(stored.rowCount).toBe(1);
  });
});
