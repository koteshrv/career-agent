import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint, resetCompanyIndex, DEFAULT_FEED_CACHE } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { useMeili } from './helpers';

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
useMeili(app);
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

  it('narrows the unfiltered search /v1/jobs to CF-IPCountry privately cached, while /v1/jobs/default serves the worldwide edge-cacheable feed', async () => {
    const resJobs = await get('/v1/jobs', { 'cf-ipcountry': 'US' });
    expect(titles(resJobs)).toEqual(['Us Job']);
    expect(resJobs.json()).toMatchObject({ country: 'US', country_source: 'ip' });
    expect(resJobs.headers['cache-control']).toMatch(/^private/);

    const resDefault = await get('/v1/jobs/default', { 'cf-ipcountry': 'US' });
    expect(titles(resDefault)).toEqual(['Fr Job', 'In Job', 'Us Job']);
    expect(resDefault.json()).toMatchObject({ country: null, country_source: null });
    expect(resDefault.headers['cache-control']).toBe(DEFAULT_FEED_CACHE);

    const resCountry = await get('/v1/jobs/default?country=US', { 'cf-ipcountry': 'IN' });
    expect(titles(resCountry)).toEqual(['Us Job']);
    expect(resCountry.json()).toMatchObject({ country: 'US', country_source: 'request' });
    expect(resCountry.headers['cache-control']).toBe(DEFAULT_FEED_CACHE);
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
  it('applies salary and notice from structured_metadata; a job that states neither still passes', async () => {
    // Words are answered by the India index (Meilisearch), so the rows are in India.
    const IN = { country_code: 'IN' };
    await seedJob({ ...IN, title: 'Java Developer' });
    await seedJob({ ...IN, title: 'Java Developer Low Pay' }, { salary_min: 400000, salary_max: 600000, currency: 'INR', salary_period: 'year' });
    await seedJob({ ...IN, title: 'Java Developer Long Notice' }, { notice_period_days: 90 });
    await seedJob({ ...IN, title: 'Cook' });
    const res = await get('/v1/jobs?nl=' + encodeURIComponent('java developer 20 lpa notice 30 days'));
    expect(titles(res)).toEqual(['Java Developer']);
    expect(res.json().parsed.ignored).toEqual([]);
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

// Migration 0035 and the seeder's structured_metadata contract: source, source_url, apply_process, hidden_reason.
describe('seeder flags and aggregator credit (0035)', () => {
  beforeEach(() => resetCompanyIndex()); // the feed cache would serve the previous test's rows
  const hw = { source: 'himalayas', source_url: 'https://himalayas.app/jobs/x', apply_process: 'simple' };

  it('exposes source, source_url, apply_process, hidden_reason and company_type on list, feed, detail and For you', async () => {
    const id = await seedJob({ title: 'Remote Dev', country_code: 'IN', location: 'Pune, India', apply_url: 'https://ats.test/apply' }, hw);
    const fields = { source: 'himalayas', source_url: hw.source_url, apply_process: 'simple', hidden_reason: null, company_type: null };
    // Lists leave out the links (url, source_url): they come with the opened job, which counts against the quota (forList in src/app.ts).
    const { source_url: _s, ...listFields } = fields;
    for (const url of ['/v1/jobs?q=remote', '/v1/jobs/default', '/v1/jobs?anywhere=1']) {
      const row = (await get(url)).json().jobs.find((j: any) => j.id === id);
      expect(row, url).toMatchObject(listFields);
      expect(row, url).not.toHaveProperty('source_url');
    }
    expect((await get(`/v1/jobs/${id}`)).json().job).toMatchObject(fields);
    const u = await signIn();
    await app.inject({ method: 'PUT', url: '/v1/profile', payload: JSON.stringify({ target_roles: ['Remote Dev'], skills: [], country: 'IN', min_score: 0 }), headers: { ...json, cookie: u.cookie } });
    const c = (await get('/v1/matches/candidates', { cookie: u.cookie })).json().candidates;
    expect(c.find((x: any) => x.job.id === id).job).toMatchObject({ ...fields, group_size: 1 });
  });

  it('hides jobs with a hidden_reason from search, the feed and For you unless include_hidden=1', async () => {
    const shown = await seedJob({ title: 'Data Engineer Visible', country_code: 'IN' });
    const hidden = await seedJob({ title: 'Data Engineer Agency', country_code: 'IN' }, { hidden_reason: 'staffing', flags: { staffing: true } });
    const ids = async (url: string, h: Record<string, string> = {}) => (await get(url, h)).json().jobs.map((j: any) => j.id);
    expect(await ids('/v1/jobs?q=data')).toEqual([shown]);
    expect(await ids('/v1/jobs/default')).not.toContain(hidden);
    expect(await ids('/v1/jobs')).not.toContain(hidden);
    // The search index never holds hidden jobs, so include_hidden applies to the Postgres lists (no words).
    expect((await ids('/v1/jobs?country=IN&include_hidden=1')).sort()).toEqual([shown, hidden].sort());
    expect(await ids('/v1/jobs/default?include_hidden=1')).toContain(hidden);
    expect((await get('/v1/jobs?country=IN&include_hidden=1')).json().jobs.find((j: any) => j.id === hidden).hidden_reason).toBe('staffing');
    expect((await get(`/v1/jobs/${hidden}`)).statusCode).toBe(200); // the detail page still opens, with the reason

    const u = await signIn();
    await app.inject({ method: 'PUT', url: '/v1/profile', payload: JSON.stringify({ target_roles: ['Data Engineer'], skills: [], country: 'IN', min_score: 0 }), headers: { ...json, cookie: u.cookie } });
    const cands = async (qs: string) => {
      const keys = await redis.keys('cand:*');
      if (keys.length) await redis.del(...keys);
      return (await get('/v1/matches/candidates' + qs, { cookie: u.cookie })).json().candidates.map((c: any) => c.job.id);
    };
    expect(await cands('')).toEqual([shown]);
    expect((await cands('?include_hidden=1')).sort()).toEqual([shown, hidden].sort());
  });

  it('anywhere=1 drops the IP and profile country', async () => {
    await seedJob({ title: 'Anywhere In', country_code: 'IN' });
    await seedJob({ title: 'Anywhere Us', country_code: 'US' });
    for (const url of ['/v1/jobs?anywhere=1', '/v1/jobs?q=anywhere&anywhere=1', '/v1/jobs/default?anywhere=1']) {
      const res = await get(url, { 'cf-ipcountry': 'US' });
      // Words with no country are answered by the India index (src/app.ts searchJobRowsUncached), so only the India job.
      expect(titles(res), url).toEqual(url.includes('q=') ? ['Anywhere In'] : ['Anywhere In', 'Anywhere Us']);
      expect(res.json(), url).toMatchObject({ country: null, country_source: null });
    }
  });

  it('SEO page: city in the title, no JSON-LD for Himalayas/Remotive, links to the job on CareerAgent only', async () => {
    const seo = async (id: string) => (await app.inject({ method: 'GET', url: `/v1/seo/jobs/${id}` })).body;
    const direct = await seedJob({ title: 'SRE', company: 'Acme', location: 'Pune, Maharashtra, India', country_code: 'IN', cleaned_description: 'Build it.', apply_url: 'https://ats.test/a' });
    const page = await seo(direct);
    expect(page).toContain('<title>SRE at Acme — Pune | CareerAgent</title>');
    expect(page).toContain('application/ld+json');
    // The employer's link comes with the opened job (counted), never on this page.
    expect(page).toContain(`href="https://careeragent.fyi/jobs/${direct}"`);
    expect(page).not.toContain('ats.test');
    const him = await seo(await seedJob({ title: 'SRE', company: 'Acme', apply_url: 'https://ats.test/b' }, hw));
    expect(him).toContain('<title>SRE at Acme | CareerAgent</title>');
    expect(him).not.toContain('application/ld+json');
    expect(him).not.toContain(hw.source_url);
    const wwr = await seo(await seedJob({ title: 'SRE', country_code: 'IN', cleaned_description: 'Build it.', apply_url: 'https://ats.test/c' }, { source: 'weworkremotely', source_url: 'https://weworkremotely.com/x' }));
    expect(wwr).toContain('application/ld+json');
    expect(wwr).not.toContain('weworkremotely.com/x');
    const rem = await seo(await seedJob({ title: 'SRE', apply_url: 'https://ats.test/d' }, { source: 'remotive', source_url: 'https://remotive.com/x' }));
    expect(rem).not.toContain('application/ld+json');
    expect(rem).not.toContain('ats.test');
  });

  it('saved searches accept the structured filters, strictly', async () => {
    const u = await signIn();
    const post = (params: object) => app.inject({ method: 'POST', url: '/v1/searches', payload: JSON.stringify({ params }), headers: { ...json, cookie: u.cookie } });
    const ok = {
      cities: ['Pune', 'Mumbai'], skills: 'python', yoe_min: '3', yoe_max: 5, salary_lpa_min: '20', salary_lpa_max: 40, notice_max_days: 30,
      job_category: 'data', company_type: 'gcc', seniority: 'senior', employment_type: 'full_time', include_hidden: '1', anywhere: true,
    };
    const res = await post(ok);
    expect(res.statusCode).toBe(201);
    expect(res.json().params).toEqual(ok);
    const okList = {
      seniority: ['mid', 'senior'],
      job_category: ['data_ai', 'software_engineering'],
    };
    const resList = await post(okList);
    expect(resList.statusCode).toBe(201);
    expect(resList.json().params).toEqual(okList);
    for (const bad of [{ yoe_min: 'three' }, { yoe_max: 99 }, { cities: [] }, { seniority: [] }, { job_category: [] }, { cities: ['Pune', 3] }, { skills: [{ a: 1 }] },
      { q: ['a', 'b'] }, { include_hidden: 'yes' }, { company_type: '<script>' }, { salary_lpa_min: -1 }]) {
      expect((await post(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
  });
});
