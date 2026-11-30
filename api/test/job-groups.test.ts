import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, { computeJobFingerprint, resetCompanyIndex } from '../src/app';
import { pool } from '../src/db';
import { redis } from '../src/redis';

// 0032: jobs.group_id. One result per group in search, the default feed and For you; members on the detail page.
const ORIGIN = 'http://localhost:5173';
let jwt = '';
const auth = () => ({ authorization: `Bearer ${jwt}` });
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function seed(f: Record<string, unknown> = {}): Promise<string> {
  const id = crypto.randomUUID();
  const url = `https://boards.greenhouse.io/g/${id}`;
  const row = { id, job_fingerprint: computeJobFingerprint(url), company: 'Acme', title: 'Platform Engineer', url,
    raw_description: 'Build platform services', country_code: 'IN', location: 'Pune', ...f };
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
  return id;
}
/** n postings of one group, one per city, oldest first so the last is the newest. */
async function group(gid: string, cities: string[], f: Record<string, unknown> = {}): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, location] of cities.entries()) {
    ids.push(await seed({ group_id: gid, location, posted_at: new Date(Date.now() - (cities.length - i) * 3600_000), ...f }));
  }
  return ids;
}
// Grouping is done by the Postgres list (a filter, no free text). A free-text search is answered by Meilisearch, whose index
// holds each posting on its own, so it is not collapsed per group; the tests here use a filter that is not text.
const search = async (qs: string) => {
  resetCompanyIndex();
  const res = await app.inject({ method: 'GET', url: `/v1/jobs?${qs}`, headers: auth() });
  expect(res.statusCode).toBe(200);
  return res.json() as { jobs: any[]; total?: number; has_more: boolean };
};

async function signIn() {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [`u${randomBytes(6).toString('hex')}@example.com`]);
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), rows[0].id]);
  return { id: rows[0].id as string, cookie: `ca_session=${token}` };
}
const candidates = async (cookie: string) => {
  const cached = await redis.keys('cand:*');
  if (cached.length) await redis.del(...cached);
  const res = await app.inject({ method: 'GET', url: '/v1/matches/candidates?limit=50', headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return res.json() as { candidates: { job: any; score: number | null }[] };
};

beforeAll(async () => {
  await app.ready();
  jwt = (app as any).jwt.sign({ human: true, ip: 'test-ip-hash' }, { expiresIn: '1h' });
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, subscriptions, jobs CASCADE');
  const counters = await redis.keys('ratelimit:*');
  if (counters.length) await redis.del(...counters);
  resetCompanyIndex();
});

describe('search', () => {
  it('returns one result per group, counted by group, with the newest member and its locations', async () => {
    const [, , newest] = await group('g1', ['Pune', 'Mumbai', 'Chennai']);
    await seed({ title: 'Platform Engineer II', company: 'Other' }); // singleton, no group_id
    const out = await search('posted_within_days=30');
    expect(out.total).toBe(2);
    expect(out.jobs).toHaveLength(2);
    const g = out.jobs.find((j) => j.company === 'Acme');
    expect(g.id).toBe(newest);
    expect(g.group_size).toBe(3);
    expect([...g.group_locations].sort()).toEqual(['Chennai', 'Mumbai', 'Pune']);
    expect(g).not.toHaveProperty('group_id');
    const single = out.jobs.find((j) => j.company === 'Other');
    expect(single).toMatchObject({ group_size: 1, group_locations: ['Pune'] });
  });

  it('treats rows without group_id as singletons, but lists identical postings once (result-time dedupe; the count is not deduplicated)', async () => {
    await seed(); await seed(); await seed();
    const out = await search('posted_within_days=30');
    expect(out.total).toBe(3);
    expect(out.jobs.map((j) => j.group_size)).toEqual([1]);
  });

  it('represents a group by its best member among those matching the filter and lists the filtered city first', async () => {
    const [pune, mumbai, delhi] = await group('g2', ['Pune', 'Mumbai', 'Delhi']);
    const out = await search('location=Pune');
    expect(out.total).toBe(1);
    expect(out.jobs[0].id).toBe(pune); // the only member matching Pune, though Delhi is newer
    expect(out.jobs[0].group_size).toBe(3);
    expect(out.jobs[0].group_locations[0]).toBe('Pune');
    expect(new Set(out.jobs[0].group_locations)).toEqual(new Set(['Pune', 'Mumbai', 'Delhi']));
    void mumbai; void delhi;
  });

  it('caps locations at five, counts only active members and pages by group', async () => {
    const ids = await group('g3', ['A1', 'B2', 'C3', 'D4', 'E5', 'F6', 'G7']);
    await pool.query(`UPDATE jobs SET status = 'expired' WHERE id = $1`, [ids[0]]);
    await pool.query(`UPDATE jobs SET is_flagged = true WHERE id = $1`, [ids[1]]);
    for (let i = 0; i < 3; i++) await seed({ company: `Co${i}` });
    const out = await search('posted_within_days=30&limit=2');
    expect(out.total).toBe(4);
    expect(out.jobs).toHaveLength(2);
    expect(out.has_more).toBe(true);
    const all = (await search('posted_within_days=30&limit=10')).jobs.find((j) => j.company === 'Acme');
    expect(all.group_size).toBe(5);
    expect(all.group_locations).toHaveLength(5);
    expect(all.group_locations).not.toContain('A1');
    expect(all.group_locations).not.toContain('B2');
  });

  it('puts the default feed (one posting per company) through the same fields', async () => {
    await group('g4', ['Pune', 'Mumbai']);
    resetCompanyIndex();
    const res = await app.inject({ method: 'GET', url: '/v1/jobs/default' });
    expect(res.json().jobs).toHaveLength(1);
    expect(res.json().jobs[0]).toMatchObject({ group_size: 2 });
  });
});

describe('job detail', () => {
  it('lists the active members with their own apply links, sorted by location', async () => {
    const ids = await group('g5', ['Pune', 'Mumbai', 'Chennai', 'Gone']);
    await pool.query(`UPDATE jobs SET status = 'expired' WHERE id = $1`, [ids[3]]);
    const res = await app.inject({ method: 'GET', url: `/v1/jobs/${ids[0]}`, headers: auth() });
    const job = res.json().job;
    expect(job.group_size).toBe(3);
    expect(job.group.map((m: any) => m.location)).toEqual(['Chennai', 'Mumbai', 'Pune']);
    expect(job.group.map((m: any) => m.url)).toEqual(job.group.map((m: any) => `https://boards.greenhouse.io/g/${m.id}`));
    expect(job.group[0]).toHaveProperty('posted_at');
    expect(job).not.toHaveProperty('group_id');
  });

  it('shows a posting without group_id as a group of one', async () => {
    const id = await seed();
    const job = (await app.inject({ method: 'GET', url: `/v1/jobs/${id}`, headers: auth() })).json().job;
    expect(job.group_size).toBe(1);
    expect(job.group.map((m: any) => m.id)).toEqual([id]);
  });
});

describe('For you', () => {
  it('collapses a group to one candidate before the per-company cap, so the cap goes to other jobs', async () => {
    process.env.MATCH_MAX_PER_COMPANY = '2';
    try {
      const u = await signIn();
      await app.inject({ method: 'PUT', url: '/v1/profile', payload: JSON.stringify({ target_roles: ['Platform Engineer'], skills: [] }),
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: u.cookie } });
      // The singles first: stage 1 breaks equal matches by newest created_at, so uncollapsed the group would come first.
      await seed({ title: 'Platform Engineer Two', raw_description: 'other text' });
      await seed({ title: 'Platform Engineer Three', raw_description: 'third text' });
      await group('g6', ['Pune', 'Mumbai', 'Chennai', 'Delhi'], { raw_description: 'same text' });
      await pool.query(`UPDATE jobs SET title = 'Platform Engineer ' || location WHERE group_id = 'g6'`); // distinct titles: only the group collapses them
      const out = await candidates(u.cookie);
      // Uncollapsed, g6's four postings would take both of Acme's two places.
      expect(out.candidates).toHaveLength(2);
      const bigs = out.candidates.filter((c) => c.job.group_size === 4);
      expect(bigs).toHaveLength(1);
      const g = bigs[0];
      expect(g.job.group_locations).toHaveLength(4);
      expect(g.job).not.toHaveProperty('group_id');
    } finally { delete process.env.MATCH_MAX_PER_COMPANY; }
  });

  it('shows a score stored on any member for the whole group and estimates it too', async () => {
    const u = await signIn();
    await app.inject({ method: 'PUT', url: '/v1/profile', payload: JSON.stringify({ target_roles: ['Platform Engineer'], skills: [] }),
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: u.cookie } });
    const [a, b] = await group('g7', ['Pune', 'Mumbai']);
    await pool.query(`INSERT INTO user_job_scores (user_id, job_id, score, verdict, reason, source) VALUES ($1, $2, 77, 'PASS', 'ok', 'match')`, [u.id, a]);
    const out = await candidates(u.cookie);
    expect(out.candidates).toHaveLength(1);
    expect(out.candidates[0].score).toBe(77);
    const est = await app.inject({ method: 'POST', url: '/v1/matches/estimate', payload: JSON.stringify({ job_ids: [b] }),
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: u.cookie } });
    expect(est.json().estimates[b].score).toBe(77);
  });
});
