import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { resetWarm } from '../src/warm';
import { lastMatchRun } from '../src/saas/matching';
import { creditPeriod, getUsage } from '../src/saas/credits';
import { runDigest, unsubscribeToken, verifyUnsubscribeToken } from '../src/saas/digest';

const ORIGIN = 'http://localhost:5173';
const CRON = { 'x-cron-token': 'cron-secret' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- fakes

// One fetch stub for both upstreams: Gemini scores every job it is shown with
// `score(job)`; Resend records what it was asked to send.
let score: (job: { id: string; title: string }) => number;
let geminiCalls = 0;
let geminiDown = false;
let geminiDelayMs = 0;
let sentEmails: any[] = [];

function stubFetch() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    if (String(url).startsWith('https://api.resend.com/')) {
      sentEmails.push(body);
      return new Response('{}', { status: 200 });
    }
    geminiCalls++;
    if (geminiDelayMs) await new Promise((r) => setTimeout(r, geminiDelayMs));
    if (geminiDown) return new Response('{}', { status: 503 });
    const prompt: string = body.contents[0].parts[0].text;
    let out: object;
    if (prompt.startsWith('Extract a candidate profile')) {
      out = { profile: { headline: 'Backend engineer', skills: ['Go', 'Postgres'], location: 'Pune' } };
      if (prompt.includes('NOTICE60')) {
        out = { profile: {
          headline: 'Backend engineer', skills: ['Go'], noticePeriodDays: 60, currentCtcLpa: 14, targetRoles: ['Backend Engineer', 'Go Developer'],
          experiences: [{ company: 'Zeta', role: 'Engineer', startDate: '2020-07', endDate: '2024-06' }],
          education: [{ institution: 'VTU', degree: 'B.E.', graduationYear: '2016-2020' }],
        } };
      }
    } else {
      const jobs = JSON.parse(prompt.match(/Jobs:\n<data>(.*?)<\/data>/s)![1]);
      out = { results: jobs.map((j: any) => ({ id: j.id, score: score(j), verdict: 'PASS', reason: `Fits ${j.title}`, matches: [], gaps: [] })) };
    }
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    });
  });
}

// ---------------------------------------------------------------- helpers

async function signIn(plan: 'free' | 'pro'): Promise<{ id: string; cookie: string }> {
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

async function setUsed(userId: string, used: number) {
  const end = (await pool.query('SELECT current_period_end FROM subscriptions WHERE user_id = $1', [userId])).rows[0].current_period_end;
  await pool.query(
    `INSERT INTO ai_credits_used (user_id, period_start, quarters) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, period_start) DO UPDATE SET quarters = EXCLUDED.quarters`,
    [userId, creditPeriod(end).start, used * 4]
  );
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

const putProfile = (cookie: string | null, profile: object, headers: Record<string, string> = { origin: ORIGIN }) =>
  app.inject({
    method: 'PUT', url: '/v1/profile', payload: JSON.stringify(profile),
    headers: { 'content-type': 'application/json', ...headers, ...(cookie ? { cookie } : {}) },
  });
const get = (url: string, cookie?: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { ...headers, ...(cookie ? { cookie } : {}) } });
const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload: JSON.stringify(payload), headers: { 'content-type': 'application/json', ...headers } });
const DAILY = { digest_enabled: true, digest_frequency: 'daily' };
const cron = (what: 'match' | 'digest') => app.inject({ method: 'POST', url: `/v1/cron/${what}`, headers: CRON });
/** POST /v1/cron/match answers 202 and works in the background: waits for that run and returns its counts as json(). */
const runMatch = async () => {
  const res = await cron('match');
  expect(res.statusCode).toBe(202);
  const result = await lastMatchRun;
  return { statusCode: res.statusCode, json: () => result };
};

async function addScore(userId: string, jobId: string, s: number, ago = '1 hour', emailed = false) {
  await pool.query(
    `INSERT INTO user_job_scores (user_id, job_id, score, reason, scored_at, emailed_at)
     VALUES ($1, $2, $3, 'Good fit', now() - $4::interval, CASE WHEN $5 THEN now() END)`,
    [userId, jobId, s, ago, emailed]
  );
}

beforeAll(async () => {
  await app.ready();
  config.cronToken = 'cron-secret';
  process.env.GEMINI_API_KEY = 'test-only-not-a-key';
});

beforeEach(async () => {
  await pool.query('TRUNCATE users, subscriptions, jobs CASCADE');
  const counters = await redis.keys('ratelimit:*');
  if (counters.length > 0) await redis.del(...counters);
  score = () => 80;
  geminiCalls = 0;
  geminiDown = false;
  geminiDelayMs = 0;
  sentEmails = [];
  config.emailProvider = 'log';
  process.env.MATCH_MAX_PER_COMPANY = '100'; // these tests seed one company; the per-company cap now applies to the keyword path too
  delete process.env.MATCH_MAX_PER_USER;
  delete process.env.MATCH_DAILY_PER_USER;
  delete process.env.DIGEST_DAILY_LIMIT;
  stubFetch();
});

// ---------------------------------------------------------------- profile

describe('/v1/profile', () => {
  it('needs a session', async () => {
    expect((await get('/v1/profile')).statusCode).toBe(401);
    expect((await putProfile(null, { skills: [] })).statusCode).toBe(401);
  });

  it('starts empty, then stores a normalized profile with defaults', async () => {
    const u = await signIn('free');
    expect((await get('/v1/profile', u.cookie)).json()).toEqual({ profile: null });

    const res = await putProfile(u.cookie, {
      skills: ['Go', ' Go ', ''], target_roles: [' Backend Engineer'], country: 'in', headline: '  ', unknown: 'dropped',
    });
    expect(res.statusCode).toBe(200);
    const profile = {
      skills: ['Go'], target_roles: ['Backend Engineer'], locations: [], excludes: [], country: 'IN', min_score: 70,
      digest_enabled: false, digest_frequency: 'weekly',
    };
    expect(res.json()).toEqual({ profile });
    expect((await get('/v1/profile', u.cookie)).json()).toEqual({ profile });

    const updated = await putProfile(u.cookie, { ...profile, min_score: 85, digest_enabled: true, digest_frequency: 'daily', digest_weekday: 3 });
    expect(updated.json().profile).toMatchObject({ min_score: 85, digest_enabled: true, digest_frequency: 'daily', digest_weekday: 3 });
  });

  it('rejects invalid profiles', async () => {
    const u = await signIn('free');
    for (const bad of [
      { min_score: 101 }, { min_score: -1 }, { min_score: 7.5 }, { country: 'IND' },
      { skills: [{ name: 'Go' }] }, { target_roles: Array(21).fill('x') }, { digest_enabled: 'maybe' },
      { digest_frequency: 'hourly' }, { digest_weekday: 7 }, [],
    ]) {
      const res = await putProfile(u.cookie, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().code).toBe('invalid_input');
    }
    expect((await get('/v1/profile', u.cookie)).json().profile).toBeNull();
  });

  it('stores the optional India fields, validated', async () => {
    const u = await signIn('free');
    const india = {
      current_ctc_lpa: 18.5, expected_ctc_lpa: 26, notice_days: 60, serving_notice: true, last_working_day: '2026-12-15',
      preferred_cities: [' Pune ', 'Bengaluru', 'Pune'], work_mode: 'hybrid', total_yoe: 6, relevant_yoe: 4.5, fresher: false, grad_year: 2019,
      yoe_pref_min: 2, yoe_pref_max: 8,
    };
    const res = await putProfile(u.cookie, india);
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({ ...india, preferred_cities: ['Pune', 'Bengaluru'] });
    expect((await get('/v1/profile', u.cookie)).json().profile).toMatchObject({ notice_days: 60, work_mode: 'hybrid' });

    const resAliased = await putProfile(u.cookie, { yoeRangeMin: 3, yoeRangeMax: 7 });
    expect(resAliased.statusCode).toBe(200);
    expect(resAliased.json().profile).toMatchObject({ yoe_pref_min: 3, yoe_pref_max: 7 });

    for (const bad of [
      { current_ctc_lpa: -1 }, { expected_ctc_lpa: 5000 }, { notice_days: 400 }, { notice_days: 30.5 }, { serving_notice: 'yes' },
      { last_working_day: '2026-13-40' }, { last_working_day: 'next month' }, { work_mode: 'wfh' }, { total_yoe: 99 },
      { total_yoe: 3, relevant_yoe: 5 }, { yoe_pref_min: 7, yoe_pref_max: 3 }, { yoeRangeMin: 9, yoeRangeMax: 4 },
      { yoe_pref_min: -1 }, { yoe_pref_max: 70 },
      { grad_year: 1800 }, { preferred_cities: Array(21).fill('Pune') }, { fresher: 'no' },
    ]) {
      expect((await putProfile(u.cookie, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
  });

  it('is CSRF-checked like the other account routes', async () => {
    const u = await signIn('free');
    expect((await putProfile(u.cookie, { skills: [] }, {})).statusCode).toBe(403);
  });

  it('POST /v1/ai/resume-import saves headline and skills, keeping what the user set', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { target_roles: ['Engineer'], min_score: 60, skills: ['Java'] });
    const res = await post('/v1/ai/resume-import', { resumeText: 'x'.repeat(60) }, { origin: ORIGIN, cookie: u.cookie });
    expect(res.statusCode).toBe(200);
    expect((await get('/v1/profile', u.cookie)).json().profile).toEqual({
      headline: 'Backend engineer', skills: ['Go', 'Postgres'], target_roles: ['Engineer'], locations: ['Pune'],
      excludes: [], min_score: 60, digest_enabled: false, digest_frequency: 'weekly',
    });
  });

  it('POST /v1/ai/resume-import fills years (from the dated roles), graduation year, notice, CTC and roles only where unset', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { skills: [], notice_days: 30 });
    const res = await post('/v1/ai/resume-import', { resumeText: `NOTICE60 ${'x'.repeat(60)}` }, { origin: ORIGIN, cookie: u.cookie });
    expect(res.json().profile).toMatchObject({ totalExperienceYears: 4, graduationYear: '2020', noticePeriodDays: 60, targetRoles: ['Backend Engineer', 'Go Developer'] });
    expect((await get('/v1/profile', u.cookie)).json().profile).toMatchObject({
      total_yoe: 4, grad_year: 2020, notice_days: 30, current_ctc_lpa: 14, target_roles: ['Backend Engineer', 'Go Developer'],
    });
  });

  it('PUT /v1/profile stores the web names for years, notice and graduation year under the matcher keys', async () => {
    const u = await signIn('pro');
    const res = await putProfile(u.cookie, { skills: [], total_experience_years: 4, notice_period_days: 60, graduation_year: '2020', work_authorization: 'INDIAN_CITIZEN' });
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({ total_yoe: 4, notice_days: 60, grad_year: 2020, work_authorization: 'INDIAN_CITIZEN' });
    expect(res.json().profile).not.toHaveProperty('total_experience_years');
  });
});

// ---------------------------------------------------------------- matches

describe('GET /v1/matches', () => {
  it('returns scores at or above min_score, newest first, with the /v1/jobs item shape', async () => {
    const u = await signIn('pro');
    const low = await seedJob({ title: 'Low' });
    const mid = await seedJob({ title: 'Mid', country_code: 'IN', apply_url: 'https://apply.example.com/mid' });
    const top = await seedJob({ title: 'Top' });
    const gone = await seedJob({ title: 'Gone', status: 'expired' });
    await addScore(u.id, low, 69, '1 minute');
    await addScore(u.id, mid, 70, '3 hours');
    await addScore(u.id, top, 95, '2 hours');
    await addScore(u.id, gone, 99, '1 minute');

    // No profile yet: the default threshold (70).
    const res = await get('/v1/matches', u.cookie);
    expect(res.statusCode).toBe(200);
    const { matches } = res.json();
    expect(matches.map((m: any) => m.job.title)).toEqual(['Top', 'Mid']);
    expect(Object.keys(matches[1].job).sort()).toEqual(
      ['apply_process', 'company', 'company_type', 'country_code', 'employment_type', 'hidden_reason', 'id', 'location', 'posted_at',
        'source', 'source_url', 'title', 'url', 'workplace_type']
    );
    expect(matches[1]).toMatchObject({ score: 70, reason: 'Good fit', job: { id: mid, url: 'https://apply.example.com/mid' } });

    // Paging, and the profile's own threshold.
    const page2 = (await get(`/v1/matches?before=${encodeURIComponent(matches[0].scored_at)}`, u.cookie)).json();
    expect(page2.matches.map((m: any) => m.job.title)).toEqual(['Mid']);
    await putProfile(u.cookie, { min_score: 90 });
    expect((await get('/v1/matches?limit=1', u.cookie)).json().matches.map((m: any) => m.score)).toEqual([95]);
    expect((await get('/v1/matches?before=yesterday-ish', u.cookie)).statusCode).toBe(400);
    expect((await get('/v1/matches')).statusCode).toBe(401);
  });
});

// ---------------------------------------------------------------- cron: match

describe('POST /v1/cron/match', () => {
  it('answers 404 without the cron token', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/cron/match' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/v1/cron/match', headers: { 'x-cron-token': 'nope' } })).statusCode).toBe(404);
  });

  it('scores only matching new jobs, without spending AI credits, and is idempotent', async () => {
    const pro = await signIn('pro');
    const free = await signIn('free'); // background matching is Pro-only
    const profile = { target_roles: ['engineer'], excludes: ['senior', 'BadCorp'], country: 'IN' };
    await putProfile(pro.cookie, profile);
    await putProfile(free.cookie, profile);
    const hit = await seedJob({ title: 'Software Engineer', country_code: 'IN' });
    await seedJob({ title: 'Platform Engineer', workplace_type: 'remote' }); // no country: not matched to an India profile any more
    await seedJob({ title: 'Senior Engineer', country_code: 'IN' });
    await seedJob({ title: 'Engineer', company: 'BadCorp Ltd', country_code: 'IN' });
    await seedJob({ title: 'Designer', country_code: 'IN' });
    await seedJob({ title: 'Engineer', country_code: 'US' });
    const old = await seedJob({ title: 'Old Engineer', country_code: 'IN', created_at: new Date(Date.now() - 5 * 86_400_000) }); // no date lookback any more

    const res = await runMatch();
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ users: 1, scored: 2, skipped: 0 });
    expect(geminiCalls).toBe(1);
    const rows = (await pool.query('SELECT user_id, job_id, score, reason FROM user_job_scores ORDER BY reason')).rows;
    expect(rows).toEqual([
      { user_id: pro.id, job_id: old, score: 80, reason: 'Fits Old Engineer' },
      { user_id: pro.id, job_id: hit, score: 80, reason: 'Fits Software Engineer' },
    ]);
    expect((await getUsage(pro.id)).creditsUsed).toBe(0);
    const logged = (await pool.query('SELECT feature, credits, status FROM ai_requests WHERE user_id = $1', [pro.id])).rows;
    expect(logged).toEqual([{ feature: 'background_match', credits: 0, status: 'ok' }]);

    // A re-run finds nothing new: no model call.
    expect((await runMatch()).json()).toEqual({ users: 1, scored: 0, skipped: 1 });
    expect(geminiCalls).toBe(1);

    // A job that arrives later is picked up on the next run.
    await seedJob({ title: 'Data Engineer', country_code: 'IN' });
    expect((await runMatch()).json()).toEqual({ users: 1, scored: 1, skipped: 0 });
  });

  it('uses preferred_cities and work_mode; the prompt has the expected CTC and the posting\'s pay in LPA, not the current CTC', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { target_roles: ['engineer'], preferred_cities: ['Pune'], work_mode: 'hybrid', expected_ctc_lpa: 40, current_ctc_lpa: 31 });
    const pune = await seedJob({
      title: 'Engineer Pune', location: 'Pune, India', workplace_type: 'hybrid',
      structured_metadata: JSON.stringify({ rules: { salary_min: 1800000, salary_max: 2400000, currency: 'INR', salary_period: 'year' } }),
    });
    const remote = await seedJob({ title: 'Engineer', location: 'Anywhere', workplace_type: 'remote' });
    await seedJob({ title: 'Engineer', location: 'Pune, India', workplace_type: 'onsite' }); // not hybrid
    await seedJob({ title: 'Engineer', location: 'Mumbai, India', workplace_type: 'hybrid' }); // not a preferred city
    await seedJob({ title: 'Engineer', location: 'Punemarket', workplace_type: 'hybrid' }); // whole words only
    let prompt = '';
    const fetchMock = vi.mocked(globalThis.fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: any, init: any) => {
      prompt = JSON.parse(init.body).contents?.[0]?.parts?.[0]?.text ?? prompt;
      return original(url, init);
    });
    expect((await runMatch()).json()).toMatchObject({ scored: 2 });
    const scored = (await pool.query('SELECT job_id FROM user_job_scores')).rows.map((r) => r.job_id);
    expect(scored.sort()).toEqual([pune, remote].sort());
    expect(prompt).toContain('"preferred_cities":["Pune"]');
    // Owner decision (Oct 24): pay fit is scored. The expected CTC goes in; the current CTC stays out.
    expect(prompt).toContain('"expected_ctc_lpa":40');
    expect(prompt).not.toContain('current_ctc_lpa');
    expect(prompt).toContain('"pay_lpa":"18-24"');
  });

  it('caps each user at MATCH_MAX_PER_USER per run and MATCH_DAILY_PER_USER per UTC day, credits or not', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { target_roles: ['engineer'] });
    for (let i = 0; i < 6; i++) await seedJob({ title: `Engineer ${i}` });
    await setUsed(u.id, 1000); // no credits left: matching does not need them

    process.env.MATCH_MAX_PER_USER = '3';
    process.env.MATCH_DAILY_PER_USER = '4';
    expect((await runMatch()).json()).toEqual({ users: 1, scored: 3, skipped: 0 });
    expect((await runMatch()).json()).toEqual({ users: 1, scored: 1, skipped: 0 });
    expect((await runMatch()).json()).toEqual({ users: 1, scored: 0, skipped: 1 });
    expect((await getUsage(u.id)).credits.used).toBe(1000);

    // Yesterday's scores do not count against today.
    await pool.query(`UPDATE user_job_scores SET scored_at = now() - INTERVAL '25 hours'`);
    expect((await runMatch()).json()).toEqual({ users: 1, scored: 2, skipped: 0 });
    expect(Number((await pool.query('SELECT COUNT(*) FROM user_job_scores')).rows[0].count)).toBe(6);
  });

  it('prunes scores older than 90 days', async () => {
    const u = await signIn('pro');
    await addScore(u.id, await seedJob(), 80, '91 days');
    const kept = await seedJob();
    await addScore(u.id, kept, 80, '89 days');
    await runMatch();
    expect((await pool.query('SELECT job_id FROM user_job_scores')).rows).toEqual([{ job_id: kept }]);
  });

  it('refuses a second run while one is in progress', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { target_roles: ['engineer'] });
    await seedJob();
    geminiDelayMs = 300;
    const a = await cron('match');
    const b = await cron('match');
    expect([a.statusCode, b.statusCode]).toEqual([202, 202]);
    expect([a.json().status, b.json().status]).toEqual(['started', 'already_running']);
    await lastMatchRun;
    expect(await redis.get('lock:cron:match')).toBeNull();
    expect(Number((await pool.query('SELECT COUNT(*) FROM user_job_scores')).rows[0].count)).toBe(1);
  });

  it('scores in batches of 20 and stops when the model fails', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { target_roles: ['engineer'] });
    for (let i = 0; i < 25; i++) await seedJob({ title: `Engineer ${i}` });
    expect((await runMatch()).json()).toEqual({ users: 1, scored: 25, skipped: 0 });
    expect(geminiCalls).toBe(2);

    await seedJob({ title: 'Engineer late' });
    geminiDown = true;
    expect((await runMatch()).json()).toEqual({ users: 1, scored: 0, skipped: 1 });
    expect((await getUsage(u.id)).creditsUsed).toBe(0);
  });
});

// ---------------------------------------------------------------- cron: digest

describe('POST /v1/cron/digest', () => {
  it('emails each user once with their new matches and marks them emailed', async () => {
    config.emailProvider = 'resend';
    process.env.DIGEST_FROM = 'CareerAgent <matches@example.com>';
    const u = await signIn('pro');
    const off = await signIn('pro');
    await putProfile(u.cookie, { min_score: 75, ...DAILY });
    await putProfile(off.cookie, { digest_frequency: 'daily' }); // never turned on
    const a = await seedJob({ title: 'Alpha Engineer', company: 'Acme' });
    const b = await seedJob({ title: 'Beta Engineer', company: 'Beta' });
    const below = await seedJob({ title: 'Below' });
    const old = await seedJob({ title: 'Old' });
    const done = await seedJob({ title: 'Done' });
    await addScore(u.id, a, 80);
    await addScore(u.id, b, 92);
    await addScore(u.id, below, 74);
    await addScore(u.id, old, 99, '30 hours');
    await addScore(u.id, done, 99, '1 hour', true);
    await addScore(off.id, a, 99);

    const res = await cron('digest');
    expect(res.json()).toEqual({ users: 1, sent: 1, failed: 0, deferred: 0 });
    expect(sentEmails).toHaveLength(1);
    const mail = sentEmails[0];
    const email = (await pool.query('SELECT email FROM users WHERE id = $1', [u.id])).rows[0].email;
    expect(mail.to).toEqual([email]);
    expect(mail.from).toBe('CareerAgent <matches@example.com>');
    expect(mail.reply_to).toBe('support@careeragent.fyi');
    expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(mail.headers['List-Unsubscribe']).toBe(
      `<${config.publicApiUrl}/v1/digest/unsubscribe?token=${encodeURIComponent(unsubscribeToken(u.id))}>`
    );
    // Best first; nothing below the threshold or already emailed. An unemailed older match still goes out.
    expect(mail.text.indexOf('Beta Engineer at Beta')).toBeLessThan(mail.text.indexOf('Alpha Engineer at Acme'));
    expect(mail.text).toContain('92/100');
    expect(mail.text).toContain('Old at Seed Co');
    expect(mail.text).not.toMatch(/Below|Done|more:/);

    const emailed = (await pool.query('SELECT job_id FROM user_job_scores WHERE emailed_at IS NOT NULL AND user_id = $1', [u.id])).rows;
    expect(emailed.map((r) => r.job_id).sort()).toEqual([a, b, old, done].sort());

    expect((await cron('digest')).json()).toEqual({ users: 0, sent: 0, failed: 0, deferred: 0 });
    expect(sentEmails).toHaveLength(1);
    delete process.env.DIGEST_FROM;
  });

  it('stops at DIGEST_DAILY_LIMIT and serves the longest-unemailed users first, so none is starved', async () => {
    process.env.DIGEST_DAILY_LIMIT = '1';
    const recent = await signIn('pro');
    const never = await signIn('pro');
    await putProfile(recent.cookie, DAILY);
    await putProfile(never.cookie, DAILY);
    await addScore(recent.id, await seedJob({ title: 'Earlier' }), 90, '3 days', true);
    await addScore(recent.id, await seedJob({ title: 'Recent new' }), 90);
    await addScore(never.id, await seedJob({ title: 'Never new' }), 80, '2 days');
    config.emailProvider = 'resend';

    expect((await cron('digest')).json()).toEqual({ users: 2, sent: 1, failed: 0, deferred: 1 });
    expect(sentEmails[0].text).toContain('Never new');
    // The next day's run: the deferred user is still waiting, and nothing aged out of the window.
    await redis.del(...(await redis.keys('ratelimit:digest-send:*')));
    expect((await cron('digest')).json()).toEqual({ users: 1, sent: 1, failed: 0, deferred: 0 });
    expect(sentEmails[1].text).toContain('Recent new');
  });

  it('lists 15 jobs, then "+N more"', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, DAILY);
    for (let i = 0; i < 17; i++) await addScore(u.id, await seedJob({ title: `Role ${i}` }), 80 + i);
    config.emailProvider = 'resend';
    await cron('digest');
    expect(sentEmails[0].text.match(/\/100 /g)).toHaveLength(15);
    expect(sentEmails[0].text).toContain('+2 more');
    expect(sentEmails[0].subject).toBe('17 new job matches on CareerAgent');
  });

  it('answers 404 without the cron token', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/cron/digest' })).statusCode).toBe(404);
  });

  it('is Pro-only and off unless turned on', async () => {
    const users = { free: await signIn('free'), pro: await signIn('pro'), unset: await signIn('pro') };
    for (const u of [users.free, users.pro]) await putProfile(u.cookie, DAILY);
    // A profile stored before digest settings existed: no digest_enabled at all.
    await pool.query(`INSERT INTO user_profiles (user_id, profile) VALUES ($1, '{"skills":[],"target_roles":[],"locations":[],"excludes":[],"min_score":70}')`, [users.unset.id]);
    const job = await seedJob();
    for (const u of Object.values(users)) await addScore(u.id, job, 90);
    config.emailProvider = 'resend';
    expect((await cron('digest')).json()).toEqual({ users: 1, sent: 1, failed: 0, deferred: 0 });
    const email = (await pool.query('SELECT email FROM users WHERE id = $1', [users.pro.id])).rows[0].email;
    expect(sentEmails.map((m) => m.to)).toEqual([[email]]);
  });

  it('sends weekly digests on the chosen weekday, Monday by default', async () => {
    const monday = await signIn('pro');
    const friday = await signIn('pro');
    await putProfile(monday.cookie, { digest_enabled: true }); // weekly is the default
    await putProfile(friday.cookie, { digest_enabled: true, digest_frequency: 'weekly', digest_weekday: 5 });
    const job = await seedJob();
    await addScore(monday.id, job, 90);
    await addScore(friday.id, job, 90);
    const log = app.log;
    expect(await runDigest(log, 2)).toMatchObject({ users: 0 }); // Tuesday
    expect(await runDigest(log, 1)).toMatchObject({ users: 1, sent: 1 });
    expect(await runDigest(log, 5)).toMatchObject({ users: 1, sent: 1 });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM user_job_scores WHERE emailed_at IS NULL')).rows[0].n).toBe(0);
  });
});

describe('/v1/digest/unsubscribe', () => {
  it('one-click POST turns the digest off without a session or Origin', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { target_roles: ['x'], digest_enabled: true });
    const token = unsubscribeToken(u.id);
    expect(verifyUnsubscribeToken(token)).toBe(u.id);

    const page = await get(`/v1/digest/unsubscribe?token=${encodeURIComponent(token)}`);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<form method="post">');
    expect((await get('/v1/profile', u.cookie)).json().profile.digest_enabled).toBe(true); // GET changes nothing

    const res = await app.inject({
      method: 'POST', url: `/v1/digest/unsubscribe?token=${encodeURIComponent(token)}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click',
    });
    expect(res.statusCode).toBe(200);
    expect((await get('/v1/profile', u.cookie)).json().profile).toMatchObject({ digest_enabled: false, target_roles: ['x'] });
  });

  it('signs with DIGEST_SECRET when it is set', async () => {
    const u = await signIn('pro');
    const before = unsubscribeToken(u.id);
    process.env.DIGEST_SECRET = 'digest-only-secret';
    try {
      expect(unsubscribeToken(u.id)).not.toBe(before);
      expect(verifyUnsubscribeToken(unsubscribeToken(u.id))).toBe(u.id);
      expect(verifyUnsubscribeToken(before)).toBeNull();
    } finally {
      delete process.env.DIGEST_SECRET;
    }
  });

  it('rejects forged and tampered tokens', async () => {
    const u = await signIn('pro');
    const other = await signIn('pro');
    await putProfile(other.cookie, { digest_enabled: true });
    const [, sig] = unsubscribeToken(u.id).split('.');
    for (const token of [`${other.id}.${sig}`, `${u.id}.`, 'garbage', `${unsubscribeToken(other.id)}.x`]) {
      expect(verifyUnsubscribeToken(token)).toBeNull();
      const res = await app.inject({ method: 'POST', url: `/v1/digest/unsubscribe?token=${encodeURIComponent(token)}` });
      expect(res.statusCode).toBe(404);
    }
    expect((await get('/v1/profile', other.cookie)).json().profile.digest_enabled).toBe(true);
  });
});

// ---------------------------------------------------------------- node tokens

describe('/v1/account/node-tokens', () => {
  const create = (cookie: string, body: object = {}) => post('/v1/account/node-tokens', body, { origin: ORIGIN, cookie });
  const check = (headers: Record<string, string>) =>
    post('/v1/jobs/check', { fingerprints: ['a'.repeat(64)] }, headers);

  it('creates a token (Free plan too), accepts it as x-node-token, and revokes it', async () => {
    const u = await signIn('free');
    expect((await check({})).statusCode).toBe(401);

    const res = await create(u.cookie, { label: ' laptop ' });
    expect(res.statusCode).toBe(200);
    const { id, token } = res.json();
    expect(token).toMatch(/^cant_[A-Za-z0-9_-]{43}$/);
    const stored = (await pool.query('SELECT token_hash, label, last_used_at FROM node_tokens WHERE id = $1', [id])).rows[0];
    expect(stored).toEqual({ token_hash: sha(token), label: 'laptop', last_used_at: null });

    const list = (await get('/v1/account/node-tokens', u.cookie)).json();
    expect(list.tokens).toEqual([{ id, label: 'laptop', created_at: expect.any(String), last_used_at: null }]);

    expect((await check({ 'x-node-token': token })).statusCode).toBe(200);
    expect((await check({ 'x-node-token': `${token}x` })).statusCode).toBe(401);
    expect((await check({ 'x-node-token': 'cant_nope' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/jobs?country=IN', headers: { 'x-node-token': token } })).statusCode).toBe(200);
    const used = (await pool.query('SELECT last_used_at FROM node_tokens WHERE id = $1', [id])).rows[0].last_used_at;
    expect(used).toBeInstanceOf(Date);

    // Another user cannot revoke it.
    const other = await signIn('free');
    const del = (cookie: string, tokenId: string) =>
      app.inject({ method: 'DELETE', url: `/v1/account/node-tokens/${tokenId}`, headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' } });
    expect((await del(other.cookie, id)).statusCode).toBe(404);
    expect((await del(u.cookie, 'not-a-uuid')).statusCode).toBe(404);
    expect((await del(u.cookie, id)).statusCode).toBe(204);
    expect((await check({ 'x-node-token': token })).statusCode).toBe(401);
    expect((await get('/v1/account/node-tokens', u.cookie)).json()).toEqual({ tokens: [] });
  });

  it('stops working when the account is deleted, and needs a session to manage', async () => {
    const u = await signIn('free');
    const { token } = (await create(u.cookie)).json();
    await pool.query('UPDATE users SET deleted_at = now() WHERE id = $1', [u.id]);
    expect((await check({ 'x-node-token': token })).statusCode).toBe(401);
    expect((await get('/v1/account/node-tokens')).statusCode).toBe(401);
    expect((await create('ca_session=nope')).statusCode).toBe(401);
  });

  it('validates the label', async () => {
    const u = await signIn('free');
    expect((await create(u.cookie, { label: 'x'.repeat(101) })).statusCode).toBe(400);
    expect((await create(u.cookie, { label: 7 })).statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------- the Jobs list, ordered by the shown score
describe('GET /v1/jobs match ordering', () => {
  const ids = (res: { json: () => any }) => res.json().jobs.map((j: any) => j.title);
  // /v1/jobs wants the human-check bearer; the session cookie says who is asking.
  const list = (url: string, cookie?: string) =>
    get(url, cookie, { authorization: `Bearer ${(app as any).jwt.sign({ human: true, ip: 'test-ip-hash' }, { expiresIn: '1h' })}` });
  beforeEach(() => resetWarm()); // the jobs are new each test; a cached search would list the last test's ids
  async function seed() {
    const u = await signIn('free');
    expect((await putProfile(u.cookie, { skills: ['Go', 'Postgres'], target_roles: ['Backend Engineer'], country: 'IN' })).statusCode).toBe(200);
    // sort=recent is newest first seen (created_at), so both dates move together here.
    const mk = (title: string, hoursAgo: number, skills: string[], at = new Date(Date.now() - hoursAgo * 3600_000)) =>
      seedJob({ title, country_code: 'IN', posted_at: at, created_at: at, structured_metadata: JSON.stringify({ tech_stack: skills }) });
    await mk('Sales Manager', 1, ['Excel']);                   // newest, poor fit
    await mk('Backend Engineer', 5, ['Go', 'Rust', 'Java', 'Kafka']); // older, partial fit
    const scored = await mk('Office Manager', 9, []);          // oldest, AI-scored 95
    await addScore(u.id, scored, 95);
    return u;
  }

  it('orders by AI score else estimate, descending, when a profile exists and no sort is given', async () => {
    const u = await seed();
    expect(ids(await list('/v1/jobs?country=IN', u.cookie))).toEqual(['Office Manager', 'Backend Engineer', 'Sales Manager']);
  });

  it('keeps newest first for sort=recent and for a signed-out reader', async () => {
    const u = await seed();
    const newest = ['Sales Manager', 'Backend Engineer', 'Office Manager'];
    expect(ids(await list('/v1/jobs?country=IN&sort=recent', u.cookie))).toEqual(newest);
    expect(ids(await list('/v1/jobs?country=IN&sort=recent'))).toEqual(newest);
  });

  it('pages the ranked order without repeats', async () => {
    const u = await seed();
    const a = (await list('/v1/jobs?country=IN&limit=2&offset=0', u.cookie)).json();
    const b = (await list('/v1/jobs?country=IN&limit=2&offset=2', u.cookie)).json();
    expect(a.has_more).toBe(true);
    expect([...a.jobs, ...b.jobs].map((j: any) => j.title)).toEqual(['Office Manager', 'Backend Engineer', 'Sales Manager']);
    expect(b.has_more).toBe(false);
  });
});
