import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEmbedKeys } from '../src/saas/embed';
import app, { computeJobFingerprint } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { storeScores } from '../src/saas/ai';
import { clearCandidatesMemoryCache } from '../src/saas/matching';

/** Hybrid stage 1 (keyword + vector), the candidates filters and paging, and POST /v1/matches/estimate. */
const { rows: ext } = await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`);
const HAS_VECTOR = ext.length > 0;
const ORIGIN = 'http://localhost:5173';
const CRON = { 'x-cron-token': 'cron-secret' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const TOPICS = ['rust', 'python', 'sales', 'design', 'kotlin'];
const vec = (text: string) => {
  const v = Array(768).fill(0);
  TOPICS.forEach((w, i) => { if (text.toLowerCase().includes(w)) v[i] = 1; });
  v[767] = 0.01;
  return v;
};
function stubFetch() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url: any, init: any) => {
    const texts = JSON.parse(init.body).requests.map((r: any) => r.content.parts[0].text);
    return Response.json({ embeddings: texts.map((t: string) => ({ values: vec(t) })) });
  });
}

async function signIn(): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [`u${randomBytes(6).toString('hex')}@example.com`]);
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), rows[0].id]);
  return { id: rows[0].id, cookie: `ca_session=${token}` };
}
let seq = 0;
async function seedJob(fields: Record<string, unknown> = {}): Promise<string> {
  const id = crypto.randomUUID();
  const row: Record<string, unknown> = {
    id, job_fingerprint: computeJobFingerprint(`https://boards.greenhouse.io/seed/${id}`),
    company: `Co ${seq++}`, title: 'Software Engineer', url: `https://boards.greenhouse.io/seed/${id}`, ...fields,
  };
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return id;
}
const putProfile = (cookie: string, profile: object) =>
  app.inject({ method: 'PUT', url: '/v1/profile', payload: JSON.stringify({ min_score: 0, ...profile }), headers: { 'content-type': 'application/json', origin: ORIGIN, cookie } });
const get = async (cookie: string, qs = '') => {
  const res = await app.inject({ method: 'GET', url: `/v1/matches/candidates${qs}`, headers: { cookie } });
  return { status: res.statusCode, body: res.json() as any };
};
const ids = (b: any) => b.candidates.map((c: any) => c.job.id);
const estimate = (cookie: string | undefined, payload: unknown, origin: string | null = ORIGIN) =>
  app.inject({
    method: 'POST', url: '/v1/matches/estimate', payload: JSON.stringify(payload),
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) },
  });

beforeAll(async () => {
  await app.ready();
  config.cronToken = 'cron-secret';
  process.env.GEMINI_API_KEY = 'test-only-not-a-key';
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, subscriptions, jobs, ai_requests CASCADE');
  const counters = await redis.keys('ratelimit:*');
  if (counters.length > 0) await redis.del(...counters);
  resetEmbedKeys();
  stubFetch();
});

describe('keyword retrieval without vectors', () => {
  it('finds jobs by skills (jobs.skills) or by roles/skills in the title over the whole corpus (no date lookback), ordered by the estimated match', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Backend Engineer'], skills: ['Kotlin', 'Postgres'] });
    const old = new Date(Date.now() - 90 * 86_400_000);
    const best = await seedJob({ title: 'Backend Engineer', created_at: old, structured_metadata: { tech_stack: ['Kotlin'], required_skills: ['postgres'] } });
    const roleOnly = await seedJob({ title: 'Backend Engineer', raw_description: 'Payments.' });
    const skillOnly = await seedJob({ title: 'Android Developer', structured_metadata: { tech_stack: ['Kotlin', 'Java'] } });
    await seedJob({ title: 'Android Developer', raw_description: 'We write Kotlin all day.' }); // a skill in the text alone: not retrieved
    await seedJob({ title: 'Pastry Chef', raw_description: 'Bread.' });
    await seedJob({ title: 'Backend Engineer', status: 'expired' });
    await seedJob({ title: 'Backend Engineer', is_flagged: true });

    const { body } = await get(u.cookie);
    expect(body.mode).toBe('keyword');
    expect(body.has_more).toBe(false);
    expect(ids(body)).toEqual([best, roleOnly, skillOnly]);
    const top = body.candidates[0];
    expect(top).toMatchObject({ similarity: null, score: null, verdict: null, skills_matched: 2, skills_total: 2, skills_have: ['Kotlin', 'postgres'], skills_missing: [] });
    expect(top.match_label).toBe('strong');
    expect(body.candidates[1].skills_total).toBe(2); // no job list: min(profile skills, 8)
    expect(body.candidates.map((c: any) => c.match)).toEqual([...body.candidates.map((c: any) => c.match)].sort((a, b) => b - a));
  });

  it('the skills pool keeps the jobs with the most skills in common, matching the profile\'s spellings', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { skills: ['Spring Boot', 'AWS (ECS, Lambda, SQS, RDS)', 'Java'] });
    const day = 86_400_000;
    // Oldest, but three skills in common, spelled as jobs.skills holds them (lower-cased, "springboot", the AWS parts).
    const strong = await seedJob({ title: 'Analyst', created_at: new Date(Date.now() - 30 * day), structured_metadata: { tech_stack: ['SpringBoot', 'SQS', 'lambda'] } });
    const weak: string[] = [];
    for (let i = 0; i < 6; i++) {
      weak.push(await seedJob({ title: 'Analyst', created_at: new Date(Date.now() - i * day), structured_metadata: { tech_stack: ['Java', 'Cobol', 'Fortran', 'Pascal', 'Ada', 'Lisp'] } }));
    }
    await seedJob({ title: 'Analyst', structured_metadata: { tech_stack: ['Cobol'] } }); // nothing in common
    // limit=1 fetches 4 per pool: by recency alone the strong job would be cut.
    const one = (await get(u.cookie, '?limit=1')).body;
    expect(ids(one)).toEqual([strong]);
    expect(one.has_more).toBe(true);
    const all = (await get(u.cookie)).body;
    expect(new Set(ids(all))).toEqual(new Set([strong, ...weak]));
  });

  it('a title-only job without a skills list is still found; the hard filters apply to both pools', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Backend Engineer'], skills: ['Java'], country: 'IN', preferred_cities: ['Bengaluru'], excludes: ['Intern'] });
    const titled = await seedJob({ title: 'Senior Backend Engineers', location: 'Bengaluru, India', country_code: 'IN' }); // no metadata: jobs.skills NULL
    const skilled = await seedJob({ title: 'Data Analyst', location: 'Bengaluru', country_code: 'IN', structured_metadata: { required_skills: ['java'] } });
    await seedJob({ title: 'Data Analyst', location: 'Austin, TX', country_code: 'US', structured_metadata: { required_skills: ['java'] } });
    await seedJob({ title: 'Backend Engineer', location: 'Pune', country_code: 'IN' });
    await seedJob({ title: 'Backend Engineer Intern', location: 'Bengaluru', country_code: 'IN' });
    await seedJob({ title: 'Data Analyst', location: 'Bengaluru', country_code: 'IN', status: 'expired', structured_metadata: { required_skills: ['java'] } });
    expect(new Set(ids((await get(u.cookie)).body))).toEqual(new Set([titled, skilled]));
  });
  it('past its 15 minutes the cached list is served at once while a background job recomputes it', async () => {
    const { id, cookie } = await signIn();
    await putProfile(cookie, { skills: ['Rust'], target_roles: [] });
    const first = await seedJob({ title: 'Rust Engineer' });
    expect(ids((await get(cookie)).body)).toEqual([first]);

    const second = await seedJob({ title: 'Rust Developer' });
    expect(ids((await get(cookie)).body)).toEqual([first]); // still fresh
    const keys = await redis.keys(`cand:${id}:*`);
    expect(keys).toHaveLength(1);
    await redis.expire(keys[0], 60);
    expect(ids((await get(cookie)).body)).toEqual([first]); // stale, not waited for
    // The per-process copy (60 s) would hide the recomputed list; drop it as if that minute had passed.
    await vi.waitFor(async () => { clearCandidatesMemoryCache(); expect(ids((await get(cookie)).body)).toContain(second); });
  });

  it('returns the stored AI score and verdict', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Engineer'] });
    const j = await seedJob({ title: 'Engineer' });
    await pool.query(`INSERT INTO user_job_scores (user_id, job_id, score, verdict, reason, source) VALUES ($1, $2, 83, 'PASS', 'ok', 'match')`, [u.id, j]);
    expect((await get(u.cookie)).body.candidates[0]).toMatchObject({ score: 83, verdict: 'PASS' });
  });
});

describe('filters and paging', () => {
  it('q, company, country, workplace_type and posted_within_days narrow the list; bad values are 400', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Engineer'] });
    const a = await seedJob({ title: 'Engineer', company: 'Acme Robotics', country_code: 'IN', workplace_type: 'remote' });
    const b = await seedJob({ title: 'Engineer', company: 'Globex', country_code: 'US', workplace_type: 'onsite', posted_at: new Date(Date.now() - 30 * 86_400_000) });
    const c = await seedJob({ title: 'Sales Lead', company: 'Initech', country_code: 'IN', workplace_type: 'hybrid', raw_description: 'Enterprise selling' });

    expect(ids((await get(u.cookie, '?company=acme')).body)).toEqual([a]);
    expect(ids((await get(u.cookie, '?country=us')).body)).toEqual([b]);
    expect(ids((await get(u.cookie, '?workplace_type=remote')).body)).toEqual([a]);
    expect(ids((await get(u.cookie, '?posted_within_days=7')).body)).toEqual([a]);
    // q searches the whole corpus, not just the profile's roles.
    expect(ids((await get(u.cookie, '?q=enterprise%20selling')).body)).toEqual([c]);
    expect(ids((await get(u.cookie, '?q=engineer&country=IN')).body)).toEqual([a]);
    // Only stop words: falls back to title/company ILIKE.
    const d = await seedJob({ title: 'Engineer', company: 'Lathe Works' });
    expect(ids((await get(u.cookie, '?q=the')).body)).toEqual([d]);
    for (const bad of ['country=IND', 'workplace_type=moon', 'posted_within_days=0', 'posted_within_days=x']) {
      expect((await get(u.cookie, `?${bad}`)).status, bad).toBe(400);
    }
  });

  it('pages with limit/offset and has_more, clamping limit to 200 and offset to 1000', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Engineer'], skills: ['Rust'] });
    // A third match the title, a third jobs.skills, a third both: each counted once.
    for (let i = 0; i < 12; i++) {
      await seedJob({ title: i % 3 === 1 ? 'Analyst' : 'Engineer', ...(i % 3 ? { structured_metadata: { tech_stack: ['Rust'] } } : {}) });
    }
    const p1 = (await get(u.cookie, '?limit=5')).body;
    const p2 = (await get(u.cookie, '?limit=5&offset=5')).body;
    const p3 = (await get(u.cookie, '?limit=5&offset=10')).body;
    expect([p1.candidates.length, p2.candidates.length, p3.candidates.length]).toEqual([5, 5, 2]);
    expect([p1.has_more, p2.has_more, p3.has_more]).toEqual([true, true, false]);
    expect(new Set([...ids(p1), ...ids(p2), ...ids(p3)]).size).toBe(12);
    expect((await get(u.cookie, '?limit=12')).body.has_more).toBe(false);
    expect((await get(u.cookie, '?limit=11')).body.has_more).toBe(true);
    expect((await get(u.cookie, '?limit=9999&offset=999999')).body).toMatchObject({ candidates: [], has_more: false });
  });

  it('needs a session; a user without a profile gets an empty list', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/matches/candidates?q=x' })).statusCode).toBe(401);
    const u = await signIn();
    expect((await get(u.cookie)).body).toEqual({ mode: 'keyword', has_more: false, min_score: 70, hidden_below_min: 0, candidates: [] });
  });
});

describe.runIf(HAS_VECTOR)('hybrid', () => {
  it('unions keyword and vector hits, with the similarity on both', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Rust Engineer'], skills: ['Rust'] });
    const text = await seedJob({ title: 'Rust Engineer', raw_description: 'rust' });
    const vecOnly = await seedJob({ title: 'Systems Developer', raw_description: 'rust' }); // "rust" is in the text too, but not the title...
    const other = await seedJob({ title: 'Sales Lead', raw_description: 'sales' });
    await app.inject({ method: 'POST', url: '/v1/cron/embed', headers: CRON });
    const { body } = await get(u.cookie);
    expect(body.mode).toBe('hybrid');
    expect(new Set(ids(body))).toEqual(new Set([text, vecOnly, other])); // `other` is only reachable through the vector path
    expect(body.candidates.every((c: any) => typeof c.similarity === 'number')).toBe(true);
    expect(ids(body)[0]).toBe(text);
    expect(ids(body).at(-1)).toBe(other);
  });

  it('a keyword hit gets its similarity even when the vector fetch did not include it', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Rust Engineer'] });
    const a = await seedJob({ title: 'Rust Engineer', raw_description: 'rust' });
    await app.inject({ method: 'POST', url: '/v1/cron/embed', headers: CRON });
    expect((await get(u.cookie)).body.candidates[0]).toMatchObject({ job: { id: a } });
    expect((await get(u.cookie)).body.candidates[0].similarity).toBeGreaterThan(0.9);
  });

  it('/estimate adds the similarity bonus when the job has a vector', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Rust Engineer'], skills: ['Rust', 'Zig'] });
    const a = await seedJob({ title: 'Rust Engineer', raw_description: 'rust' });
    const before = (await estimate(u.cookie, { job_ids: [a] })).json().estimates[a].match;
    await app.inject({ method: 'POST', url: '/v1/cron/embed', headers: CRON });
    const after = (await estimate(u.cookie, { job_ids: [a] })).json().estimates[a].match;
    expect(before).toBe(69); // skills 1/2, title 1: 100 * (0.25 + 0.3) / 0.8
    expect(after).toBeGreaterThan(before); // + the similarity bonus (its size is matchscore's calibration, tested in matchscore.pure)
  });
});

describe('POST /v1/matches/estimate', () => {
  it('needs a session and an allowlisted Origin, and validates the body', async () => {
    const u = await signIn();
    const j = await seedJob();
    expect((await estimate(undefined, { job_ids: [j] })).statusCode).toBe(401);
    expect((await estimate(u.cookie, { job_ids: [j] }, null)).statusCode).toBe(403);
    expect((await estimate(u.cookie, { job_ids: [j] }, 'https://evil.example')).statusCode).toBe(403);
    for (const bad of [{}, { job_ids: [] }, { job_ids: ['nope'] }, { job_ids: Array.from({ length: 101 }, () => crypto.randomUUID()) }]) {
      expect((await estimate(u.cookie, bad)).statusCode, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
    expect((await estimate(u.cookie, { job_ids: Array.from({ length: 100 }, () => crypto.randomUUID()) })).statusCode).toBe(200);
  });

  it('returns an estimate per existing id, skipping unknown ones, with the stored score and verdict', async () => {
    const u = await signIn();
    await putProfile(u.cookie, { target_roles: ['Backend Engineer'], skills: ['Go', 'Kubernetes'], total_yoe: 4 });
    const a = await seedJob({ title: 'Backend Engineer', structured_metadata: { required_skills: ['golang', 'k8s', 'Terraform'], yoe_min: 3, yoe_max: 6 } });
    const b = await seedJob({ title: 'Pastry Chef' });
    await pool.query(`INSERT INTO user_job_scores (user_id, job_id, score, verdict, reason, source) VALUES ($1, $2, 61, 'MARGINAL', 'ok', 'evaluate')`, [u.id, a]);
    const ghost = crypto.randomUUID();
    const res = await estimate(u.cookie, { job_ids: [a, b, ghost] });
    expect(res.statusCode).toBe(200);
    const { estimates } = res.json();
    expect(Object.keys(estimates).sort()).toEqual([a, b].sort());
    expect(estimates[a]).toEqual({
      match: expect.any(Number), match_label: 'strong', skills_have: ['golang', 'k8s'], skills_missing: ['Terraform'], skills_matched: 2, skills_total: 3,
      score: 61, verdict: 'MARGINAL',
    });
    expect(estimates[b]).toMatchObject({ match_label: 'low', score: null, verdict: null });
  });
});

describe('the candidates list is cached for 15 minutes', () => {
  it('serves a repeat request from Redis, and a stored score or a new profile drops it', async () => {
    const u = await signIn();
    expect((await putProfile(u.cookie, { target_roles: ['Rust Engineer'], skills: ['Rust'], open_to: { india: true } })).statusCode).toBe(200);
    const first = await seedJob({ title: 'Rust Engineer', country_code: 'IN' });
    const a = await get(u.cookie);
    expect(ids(a.body)).toEqual([first]);

    const second = await seedJob({ title: 'Rust Engineer', country_code: 'IN' });
    expect(ids((await get(u.cookie)).body)).toEqual([first]); // cached: the new job is not there yet

    await storeScores(u.id, [{ id: first, score: 80, verdict: 'PASS', reason: 'ok', matches: [], gaps: [] }], 'evaluate');
    const after = await get(u.cookie);
    expect(ids(after.body).sort()).toEqual([first, second].sort()); // the score busted it
    expect(after.body.candidates.find((c: any) => c.job.id === first).score).toBe(80);

    const third = await seedJob({ title: 'Rust Engineer', country_code: 'IN' });
    expect(ids((await get(u.cookie)).body)).not.toContain(third); // cached again
    expect((await putProfile(u.cookie, { target_roles: ['Rust Engineer'], skills: ['Rust', 'Go'], open_to: { india: true } })).statusCode).toBe(200);
    expect(ids((await get(u.cookie)).body)).toContain(third); // another profile, another key
  });
});
