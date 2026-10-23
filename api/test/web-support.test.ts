import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';

const ORIGIN = 'http://localhost:5173';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const json = { 'content-type': 'application/json', origin: ORIGIN };

async function signIn(): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [`u${randomBytes(6).toString('hex')}@example.com`]);
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), rows[0].id]);
  return { id: rows[0].id, cookie: `ca_session=${token}` };
}
async function seedJob(fields: Record<string, unknown> = {}, meta?: object): Promise<string> {
  const id = crypto.randomUUID();
  const row: Record<string, unknown> = {
    id, job_fingerprint: computeJobFingerprint(`https://x.test/${id}`), company: `Co ${id.slice(0, 6)}`, title: 'Software Engineer',
    url: `https://x.test/${id}`, ...fields, ...(meta ? { structured_metadata: JSON.stringify(meta) } : {}),
  };
  const cols = Object.keys(row);
  await pool.query(`INSERT INTO jobs (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return id;
}
let jwt = '';
// /v1/jobs wants a reader JWT (as api.test.ts); the cookie routes ignore it.
const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${jwt}`, ...headers } });
const titles = (res: { json(): any }) => res.json().jobs.map((j: any) => j.title).sort();

beforeAll(async () => {
  await app.ready();
  jwt = (app as any).jwt.sign({ human: true, ip: 'test-ip-hash' }, { expiresIn: '1h' });
  config.cronToken = 'cron-secret';
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, jobs CASCADE');
  const keys = await redis.keys('cand:*');
  if (keys.length) await redis.del(...keys);
  // The feed cache is per process; each test uses fresh titles, and country-keyed entries are distinct, so no reset is needed.
});

describe('GET /v1/auth/session signed out', () => {
  it('is 200 {user: null}, uncached', async () => {
    const res = await get('/v1/auth/session');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ user: null });
    expect(res.headers['cache-control']).toBe('no-store');
  });
  it('still returns the session for a signed-in cookie', async () => {
    const u = await signIn();
    expect((await get('/v1/auth/session', { cookie: u.cookie })).json().user.id).toBe(u.id);
  });
});

describe('default country from the visitor', () => {
  beforeEach(async () => {
    await seedJob({ title: 'In Job', country_code: 'IN', location: 'Pune, India' });
    await seedJob({ title: 'Us Job', country_code: 'US', location: 'Austin, TX' });
    await seedJob({ title: 'Fr Job', country_code: 'FR', location: 'Paris' });
  });

  it('narrows the unfiltered feed and /v1/jobs/default to CF-IPCountry, privately cached, and echoes it', async () => {
    for (const url of ['/v1/jobs', '/v1/jobs/default']) {
      const res = await get(url, { 'cf-ipcountry': 'US' });
      expect(titles(res), url).toEqual(['Us Job']);
      expect(res.json()).toMatchObject({ country: 'US', country_source: 'ip' });
      expect(res.headers['cache-control']).toMatch(/^private/);
    }
  });
  it('leaves everything worldwide and publicly cacheable without a usable header (absent, XX, T1)', async () => {
    for (const h of [{}, { 'cf-ipcountry': 'XX' }, { 'cf-ipcountry': 'T1' }]) {
      const res = await get('/v1/jobs', h);
      expect(res.json().jobs).toHaveLength(3);
      expect(res.json()).toMatchObject({ country: null, country_source: null });
      expect(res.headers['cache-control']).toMatch(/^public/);
    }
  });
  it('an explicit country wins over the IP, and location=India counts as a request', async () => {
    const res = await get('/v1/jobs?country=FR', { 'cf-ipcountry': 'US' });
    expect(titles(res)).toEqual(['Fr Job']);
    expect(res.json()).toMatchObject({ country: 'FR', country_source: 'request' });
    expect(res.headers['cache-control']).toMatch(/^public/);
    const loc = await get('/v1/jobs?location=India', { 'cf-ipcountry': 'US' });
    expect(titles(loc)).toEqual(['In Job']);
    expect(loc.json()).toMatchObject({ country: 'IN', country_source: 'request' });
  });
  it('applies to searches too, and the saved profile country beats the IP', async () => {
    await seedJob({ title: 'Rust Dev', country_code: 'US' });
    await seedJob({ title: 'Rust Dev', country_code: 'IN', location: 'Pune' });
    const ip = await get('/v1/jobs?q=rust', { 'cf-ipcountry': 'IN' });
    expect(ip.json().jobs.map((j: any) => j.country_code)).toEqual(['IN']);
    expect(ip.json().country_source).toBe('ip');

    const u = await signIn();
    const put = await app.inject({ method: 'PUT', url: '/v1/profile', payload: JSON.stringify({ country: 'US', skills: ['rust'] }), headers: { ...json, cookie: u.cookie } });
    expect(put.statusCode).toBe(200);
    const prof = await get('/v1/jobs?q=rust', { 'cf-ipcountry': 'IN', cookie: u.cookie });
    expect(prof.json().jobs.map((j: any) => j.country_code)).toEqual(['US']);
    expect(prof.json()).toMatchObject({ country: 'US', country_source: 'profile' });
    expect(prof.headers['cache-control']).toMatch(/^private/);
  });
});

describe('GET /v1/jobs?nl=', () => {
  it('applies the filters that have columns and returns parsed chips', async () => {
    const meta = (o: object) => ({ schema_version: 2, tech_stack: ['Python'], cities: ['Pune'], seniority: 'senior', yoe_min: 3, yoe_max: 6, ...o });
    const loc = { country_code: 'IN', workplace_type: 'hybrid', location: 'Pune, India' };
    await seedJob({ ...loc, title: 'Match' }, meta({}));
    await seedJob({ ...loc, title: 'Wrong city' }, meta({ cities: ['Mumbai'] }));
    await seedJob({ ...loc, title: 'Wrong seniority' }, meta({ seniority: 'lead' }));
    await seedJob({ ...loc, title: 'Too junior', }, meta({ yoe_min: 0, yoe_max: 1 }));
    await seedJob({ ...loc, title: 'Wrong skill' }, meta({ tech_stack: ['Java'] }));
    const res = await get('/v1/jobs?nl=' + encodeURIComponent('senior python pune 3-5 years'));
    expect(res.statusCode).toBe(200);
    expect(titles(res)).toEqual(['Match']);
    const { parsed } = res.json();
    expect(parsed.filters).toMatchObject({ cities: ['Pune'], seniority: 'senior', skills: ['python'], yoe_min: 3, yoe_max: 5, country: 'IN' });
    expect(parsed.explain).toContain('City: Pune');
    expect(parsed.ignored).toEqual([]);
    expect(res.json().country).toBe('IN');
  });
  it('accepts salary and notice but does not filter on them; the rest is free text', async () => {
    await seedJob({ title: 'Java Developer' });
    await seedJob({ title: 'Cook' });
    const res = await get('/v1/jobs?nl=' + encodeURIComponent('java developer 20 lpa notice 30 days'));
    expect(titles(res)).toEqual(['Java Developer']);
    expect(res.json().parsed.ignored).toEqual(expect.arrayContaining(['salary_lpa_min', 'notice_max_days']));
    expect(res.json().parsed.text).toContain('developer');
  });
});

describe('saved searches', () => {
  it('creates, lists, deletes, per user and capped at 20', async () => {
    const a = await signIn(), b = await signIn();
    const post = (cookie: string, body: object) => app.inject({ method: 'POST', url: '/v1/searches', payload: JSON.stringify(body), headers: { ...json, cookie } });
    expect((await app.inject({ method: 'POST', url: '/v1/searches', payload: '{"params":{"q":"x"}}', headers: json })).statusCode).toBe(401);
    expect((await post(a.cookie, { params: { bogus: 1 } })).statusCode).toBe(400);
    expect((await post(a.cookie, { params: {} })).statusCode).toBe(400);
    const first = await post(a.cookie, { name: 'Rust in Pune', params: { q: 'rust', location: 'Pune', posted_within_days: 7 } });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ name: 'Rust in Pune', params: { q: 'rust', location: 'Pune', posted_within_days: 7 } });
    for (let i = 1; i < 20; i++) expect((await post(a.cookie, { params: { nl: `job ${i}` } })).statusCode).toBe(201);
    const over = await post(a.cookie, { params: { q: 'one too many' } });
    expect(over.statusCode).toBe(409);
    expect(over.json().code).toBe('limit_reached');
    expect((await post(b.cookie, { params: { q: 'mine' } })).statusCode).toBe(201); // the cap is per user

    const list = await get('/v1/searches', { cookie: a.cookie });
    expect(list.json().searches).toHaveLength(20);
    expect(list.json().max).toBe(20);
    const del = (cookie: string) => app.inject({ method: 'DELETE', url: `/v1/searches/${first.json().id}`, headers: { ...json, cookie } });
    expect((await del(b.cookie)).statusCode).toBe(404); // not b's
    expect((await del(a.cookie)).statusCode).toBe(204);
    expect((await del(a.cookie)).statusCode).toBe(404);
    expect((await get('/v1/searches', { cookie: a.cookie })).json().searches).toHaveLength(19);
    expect((await app.inject({ method: 'DELETE', url: '/v1/searches/not-a-uuid', headers: { ...json, cookie: a.cookie } })).statusCode).toBe(404);
  });
});

describe('GET /v1/matches/candidates ordering and min_score', () => {
  const put = (cookie: string, profile: object) =>
    app.inject({ method: 'PUT', url: '/v1/profile', payload: JSON.stringify(profile), headers: { ...json, cookie } });
  const cands = async (cookie: string, qs = '') => {
    const keys = await redis.keys('cand:*');
    if (keys.length) await redis.del(...keys);
    const res = await get('/v1/matches/candidates' + qs, { cookie });
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  const meta = (skills: string[]) => ({ schema_version: 2, tech_stack: skills });
  const shown = (c: any) => c.score ?? c.match;

  it('sorts by the shown score, cuts at min_score (default 70), and offers a below-minimum tail on request', async () => {
    const u = await signIn();
    await put(u.cookie, { skills: ['rust', 'python', 'go'], target_roles: ['Backend Engineer'], total_yoe: 4, country: 'IN' });
    const strong = await seedJob({ title: 'Backend Engineer', country_code: 'IN' }, meta(['rust', 'python', 'go']));
    const aiHigh = await seedJob({ title: 'Backend Engineer II', country_code: 'IN' }, meta(['rust', 'python', 'go']));
    const aiMid = await seedJob({ title: 'Backend Engineer V', country_code: 'IN' }, meta(['rust', 'python', 'go']));
    const aiLow = await seedJob({ title: 'Backend Engineer III', country_code: 'IN' }, meta(['rust', 'python', 'go']));
    const weak = await seedJob({ title: 'Backend Engineer IV', country_code: 'IN' }, meta(['rust', 'cobol', 'fortran', 'ada', 'perl', 'lisp']));
    await pool.query('INSERT INTO user_job_scores (user_id, job_id, score) VALUES ($1, $2, 99), ($1, $3, 20), ($1, $4, 85)', [u.id, aiHigh, aiLow, aiMid]);

    const body = await cands(u.cookie);
    const ids = body.candidates.map((c: any) => c.job.id);
    expect(ids).toContain(strong);
    expect(ids).toContain(aiMid);
    expect(ids).not.toContain(aiLow); // AI 20 < 70, though its estimate is high
    expect(ids).not.toContain(weak);
    const s = body.candidates.map(shown);
    expect(s).toEqual([...s].sort((x: number, y: number) => y - x));
    expect(s.every((x: number) => x >= 70)).toBe(true);
    expect(s).toContain(85); // aiMid sits at its AI score, below estimate-100 jobs
    expect(s.indexOf(85)).toBeGreaterThan(s.indexOf(99));
    expect(body).toMatchObject({ min_score: 70 });
    expect(body.hidden_below_min).toBeGreaterThanOrEqual(2);
    expect(body.below_min).toBeUndefined();

    const tail = await cands(u.cookie, '?below_min=5');
    expect(tail.below_min.length).toBeGreaterThanOrEqual(2);
    expect(tail.below_min.every((c: any) => shown(c) < 70)).toBe(true);
    expect(tail.candidates.map((c: any) => c.job.id)).toEqual(ids);

    await put(u.cookie, { skills: ['rust', 'python', 'go'], target_roles: ['Backend Engineer'], total_yoe: 4, country: 'IN', min_score: 0 });
    const all = (await cands(u.cookie)).candidates;
    expect(all.map((c: any) => c.job.id)).toContain(weak);
    const all_s = all.map(shown);
    expect(all_s).toEqual([...all_s].sort((x: number, y: number) => y - x));
  });

  it('ranks Staff/Head roles below the plain one for a 4-year profile', async () => {
    const u = await signIn();
    await put(u.cookie, { skills: ['rust'], target_roles: ['Backend Engineer'], total_yoe: 4, country: 'IN', min_score: 0 });
    const m = meta(['rust']);
    const plain = await seedJob({ title: 'Backend Engineer', country_code: 'IN' }, m);
    const staff = await seedJob({ title: 'Staff Backend Engineer', country_code: 'IN' }, m);
    const head = await seedJob({ title: 'Head of Backend Engineer', country_code: 'IN' }, m);
    const ids = (await cands(u.cookie)).candidates.map((c: any) => c.job.id);
    expect(ids.indexOf(plain)).toBeLessThan(ids.indexOf(staff));
    expect(ids.indexOf(staff)).toBeLessThan(ids.indexOf(head));
  });
});
