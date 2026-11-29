import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { runRankTick } from '../src/saas/rank-build';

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
  // jobs.skills is derived by a trigger from structured_metadata.required_skills.
  if (Array.isArray(row.skills)) { row.structured_metadata = JSON.stringify({ required_skills: row.skills }); delete row.skills; }
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return id;
}

const candidates = async (cookie: string, query = '') => (await getCandidates(cookie, query)).json();
const ids = (body: any) => body.candidates.map((c: any) => c.job.id as string);
const tick = () => runRankTick(null, { inline: true });
const GOOD = { title: 'Backend Engineer', skills: ['Rust', 'Postgres', 'Docker'] };

describe('stored Rank all: POST /v1/matches/rank-all, GET .../status, GET /v1/matches/candidates', () => {
  beforeEach(async () => {
    await redis.flushdb().catch(() => undefined);
    process.env.RANK_DEBOUNCE_S = '0';
    process.env.RANK_LAG_S = '0';
    process.env.RANK_MIN_GAP_S = '0'; // a profile edit rebuilds at once; the 10-minute gap has its own place in selfhost-rank.test.ts
    process.env.RANK_INCR_EVERY_S = '0';
    await pool.query('DELETE FROM user_rank_state');
    await pool.query('DELETE FROM jobs'); // each test ranks its own corpus
  });

  it('requires session auth', async () => {
    expect((await postRankAll()).statusCode).toBe(401);
    expect((await getStatus()).statusCode).toBe(401);
  });

  it('is the same for free and Pro: queued on first request, built by the scheduler, then an instant read', async () => {
    for (const plan of ['free', 'pro'] as const) {
      const u = await signIn(plan);
      await putProfile(u.cookie, { skills: ['Rust', 'Postgres', 'Docker'], target_roles: ['Backend Engineer'], min_score: 60 });
      const good = await seedJob({ ...GOOD, company: `Co ${plan}` });
      expect((await getStatus(u.cookie)).json()).toMatchObject({ state: 'running', ready: false, mode: 'exact' });
      // Until it is built the candidates route serves stage 1 and says so.
      const before = await candidates(u.cookie);
      expect(before.rank).toMatchObject({ state: 'running', ready: false });
      expect(await tick()).toBe('build');
      const s = (await getStatus(u.cookie)).json();
      expect(s).toMatchObject({ state: 'ready', ready: true, refreshing: false, progress: null });
      expect(s.ranked).toBeGreaterThanOrEqual(1);
      expect(s.finished_at).toBeTruthy();
      const after = await candidates(u.cookie);
      expect(after.mode).toBe('exact');
      expect(after.rank).toMatchObject({ state: 'ready', ready: true });
      expect(ids(after)).toContain(good);
    }
  });

  it('read gate: estimate inside the margin shows, below it does not; AI score overrides both ways; no per-company cap', async () => {
    const u = await signIn('free');
    await putProfile(u.cookie, { skills: ['Rust', 'Postgres', 'Docker'], target_roles: ['Backend Engineer'], min_score: 60 });
    const strong = await seedJob({ ...GOOD, company: 'Acme' });
    const strong2 = await seedJob({ ...GOOD, title: 'Backend Engineer II', company: 'Acme' });
    const weak = await seedJob({ title: 'Pastry Chef', skills: ['Baking'], company: 'Bakery' });
    const aiYes = await seedJob({ title: 'Platform Engineer', skills: ['Rust'], company: 'AiYes' }); // weak estimate, AI likes it
    const aiNo = await seedJob({ ...GOOD, title: 'Backend Engineer III', company: 'AiNo' }); // strong estimate, AI rejects it
    await pool.query(`INSERT INTO user_job_scores (user_id, job_id, score, reason) VALUES ($1, $2, 92, 'x'), ($1, $3, 30, 'x')`, [u.id, aiYes, aiNo]);
    await getStatus(u.cookie);
    await tick();
    const body = await candidates(u.cookie, 'limit=50');
    const got = ids(body);
    expect(got).toEqual(expect.arrayContaining([strong, strong2, aiYes]));
    expect(got).not.toContain(weak);
    expect(got).not.toContain(aiNo);
    expect(body.candidates.find((c: any) => c.job.id === aiYes).score).toBe(92);
  });

  it('pages and filters at read time without a rebuild', async () => {
    const u = await signIn('free');
    await putProfile(u.cookie, { skills: ['Rust', 'Postgres', 'Docker'], target_roles: ['Backend Engineer'], min_score: 60 });
    for (let i = 0; i < 5; i++) await seedJob({ ...GOOD, title: `Backend Engineer ${i}`, company: i < 3 ? 'Alpha' : 'Beta', workplace_type: i < 3 ? 'remote' : 'onsite' });
    await getStatus(u.cookie);
    await tick();
    const p1 = await candidates(u.cookie, 'limit=2');
    expect(p1.candidates).toHaveLength(2);
    expect(p1.has_more).toBe(true);
    const p2 = await candidates(u.cookie, 'limit=2&offset=2');
    const p3 = await candidates(u.cookie, 'limit=2&offset=4');
    expect(new Set([...ids(p1), ...ids(p2), ...ids(p3)]).size).toBe(5);
    expect(p3.has_more).toBe(false);
    const alpha = await candidates(u.cookie, 'company=Alpha');
    expect(alpha.candidates).toHaveLength(3);
    const remote = await candidates(u.cookie, 'workplace_type=remote');
    expect(remote.candidates).toHaveLength(3);
  });

  it('a profile change builds a new version while the old list keeps being served, then swaps and deletes the old rows', async () => {
    const u = await signIn('free');
    await putProfile(u.cookie, { skills: ['Rust', 'Postgres', 'Docker'], target_roles: ['Backend Engineer'], min_score: 60 });
    const rust = await seedJob({ ...GOOD, company: 'RustCo' });
    const py = await seedJob({ title: 'Data Engineer', skills: ['Python', 'Spark', 'Airflow'], company: 'PyCo' });
    await getStatus(u.cookie);
    await tick();
    expect(ids(await candidates(u.cookie))).toContain(rust);
    const v1 = (await pool.query('SELECT version FROM user_rank_state WHERE user_id = $1', [u.id])).rows[0].version;

    await putProfile(u.cookie, { skills: ['Python', 'Spark', 'Airflow'], target_roles: ['Data Engineer'], min_score: 60 });
    const mid = (await getStatus(u.cookie)).json(); // queued, not built: still ready on the old version
    expect(mid).toMatchObject({ state: 'ready', ready: true, refreshing: true });
    expect(ids(await candidates(u.cookie))).toContain(rust);
    expect(await tick()).toBe('build');
    const after = await candidates(u.cookie);
    expect(ids(after)).toContain(py);
    expect(ids(after)).not.toContain(rust);
    const st = (await pool.query('SELECT version FROM user_rank_state WHERE user_id = $1', [u.id])).rows[0];
    expect(st.version).toBeGreaterThan(v1);
    const left = await pool.query('SELECT DISTINCT version FROM user_rank_scores WHERE user_id = $1', [u.id]);
    expect(left.rows.map((r) => r.version)).toEqual([st.version]);
    // Editing a field that does not change scores does not queue anything.
    await putProfile(u.cookie, { skills: ['Python', 'Spark', 'Airflow'], target_roles: ['Data Engineer'], min_score: 60, headline: 'Hello' });
    expect((await getStatus(u.cookie)).json()).toMatchObject({ state: 'ready', refreshing: false });
  });

  it('incremental pass scores jobs added after the build, advances the cursor, and a second pass finds nothing new', async () => {
    const u = await signIn('free');
    await putProfile(u.cookie, { skills: ['Rust', 'Postgres', 'Docker'], target_roles: ['Backend Engineer'], min_score: 60 });
    await seedJob({ ...GOOD, company: 'Old' });
    await getStatus(u.cookie);
    await tick();
    const cur = async () => (await pool.query('SELECT scored_through::text AS t FROM user_rank_state WHERE user_id = $1', [u.id])).rows[0].t;
    const c0 = await cur();
    await new Promise((r) => setTimeout(r, 20));
    const fresh = await seedJob({ ...GOOD, title: 'Backend Engineer Fresh', company: 'Fresh' });
    expect(ids(await candidates(u.cookie))).not.toContain(fresh);
    expect(await tick()).toBe('incremental');
    expect(ids(await candidates(u.cookie, 'limit=51'))).toContain(fresh); // another page size: the 60 s in-process page cache is keyed by it
    expect(await cur() > c0).toBe(true);
    const n = (await pool.query('SELECT count(*)::int AS n FROM user_rank_scores WHERE user_id = $1', [u.id])).rows[0].n;
    await tick();
    expect((await pool.query('SELECT count(*)::int AS n FROM user_rank_scores WHERE user_id = $1', [u.id])).rows[0].n).toBe(n);
  });

  it('dead jobs are purged from the store', async () => {
    const u = await signIn('free');
    await putProfile(u.cookie, { skills: ['Rust', 'Postgres', 'Docker'], target_roles: ['Backend Engineer'], min_score: 60 });
    const gone = await seedJob({ ...GOOD, company: 'Gone' });
    await getStatus(u.cookie);
    await tick();
    await pool.query("UPDATE jobs SET status = 'closed' WHERE id = $1", [gone]);
    const { purgeDead } = await import('../src/saas/rank-build');
    await purgeDead();
    expect((await pool.query('SELECT 1 FROM user_rank_scores WHERE job_id = $1', [gone])).rowCount).toBe(0);
  });

  it('force rebuild is rate limited per user', async () => {
    const u = await signIn('free');
    await putProfile(u.cookie, { skills: ['Rust'], target_roles: ['Backend Engineer'], min_score: 60 });
    await getStatus(u.cookie);
    await tick();
    const a = await postRankAll(u.cookie, { force: true });
    expect(a.statusCode).toBe(202);
    expect(a.json()).toMatchObject({ state: 'ready' }); // the served list stays visible while it rebuilds
    const b = await postRankAll(u.cookie, { force: true });
    expect(b.statusCode).toBe(429);
    expect(b.json()).toMatchObject({ code: 'rate_limited' });
    // A plain POST (no force) is always allowed: it only confirms the state.
    expect((await postRankAll(u.cookie)).statusCode).toBe(202);
  });

  it('a failed build backs off and never wedges the queue', async () => {
    const bad = await signIn('free');
    const good = await signIn('free');
    await putProfile(bad.cookie, { skills: ['Rust'], target_roles: ['Backend Engineer'], min_score: 60 });
    await putProfile(good.cookie, { skills: ['Rust'], target_roles: ['Backend Engineer'], min_score: 60 });
    await seedJob({ ...GOOD, company: 'X' });
    await getStatus(bad.cookie);
    await tick(); // builds `bad`'s first (oldest due), fine
    await getStatus(good.cookie);
    await pool.query(`UPDATE user_rank_state SET state = 'failed', attempts = 3, run_after = now() + interval '1 hour' WHERE user_id = $1`, [bad.id]);
    expect(await tick()).toBe('build'); // `good` is built even though `bad` is failed and backed off
    expect((await getStatus(good.cookie)).json()).toMatchObject({ state: 'ready' });
    expect((await getStatus(bad.cookie)).json()).toMatchObject({ state: 'ready', ready: true, error: 'build_failed' });
  });
});
