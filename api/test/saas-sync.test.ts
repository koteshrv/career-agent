import crypto from 'node:crypto';
import Fastify from 'fastify';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import app from '../src/app';
import { pool } from '../src/db';
import { aiRoutes, type ModelClient } from '../src/saas/ai';
import { purgeDeletedAccounts } from '../src/saas/auth';
import { syncRoutes } from '../src/saas/sync';

const ORIGIN = 'http://localhost:5173';

// POST /v1/ai/evaluate needs a model; this app has a fake one. `app` is the real one (CSRF, error shape, delete).
let nextReply = '';
const fakeModel: ModelClient = { generateJson: async () => ({ text: nextReply, model: 'fake', tokensIn: 10, tokensOut: 10 }) };
const aiApp = Fastify();
aiApp.register(aiRoutes, { model: fakeModel });
aiApp.register(syncRoutes);

async function signIn(): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email) VALUES ($1) RETURNING id', [`s${crypto.randomBytes(6).toString('hex')}@example.com`]);
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [
    crypto.createHash('sha256').update(token).digest('hex'), rows[0].id,
  ]);
  return { id: rows[0].id, cookie: `ca_session=${token}` };
}

async function seedJob(title = 'Backend Engineer'): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query('INSERT INTO jobs (id, job_fingerprint, company, title, url) VALUES ($1, $2, $3, $4, $5)', [
    id, `fp-${id}`, 'Acme', title, `https://boards.greenhouse.io/acme/${id}`,
  ]);
  return id;
}

const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, cookie: string | null, payload?: object) =>
  app.inject({
    method, url,
    headers: { origin: ORIGIN, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    ...(payload ? { payload: JSON.stringify(payload) } : {}),
  });

/** Every byte the database holds for a user's sync rows, as text: free text must not appear in it. */
async function rawRows(userId: string): Promise<string> {
  const q = async (t: string) => (await pool.query(`SELECT row_to_json(x)::text AS r FROM ${t} x WHERE user_id = $1`, [userId])).rows.map((r) => r.r);
  return [...(await q('user_profile_details')), ...(await q('user_pipeline')), ...(await q('user_drafts')), ...(await q('user_answers'))].join('\n');
}

const profile = { firstName: 'Asha', summary: 'Backend engineer, payments APIs.', skills: ['TypeScript'], experiences: [] };

beforeAll(async () => {
  await app.ready();
  await aiApp.ready();
});

describe('account sync', () => {
  it('needs a session and an allowed origin', async () => {
    expect((await call('GET', '/v1/pipeline', null)).statusCode).toBe(401);
    expect((await call('GET', '/v1/profile/details', null)).statusCode).toBe(401);
    const u = await signIn();
    const res = await app.inject({
      method: 'PUT', url: '/v1/pipeline/x1', payload: JSON.stringify({ item: { status: 'SAVED' } }),
      headers: { origin: 'https://evil.example', 'content-type': 'application/json', cookie: u.cookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it('keeps the full profile, encrypted, and returns it to another session', async () => {
    const u = await signIn();
    const details = { profile: { ...profile, phone: '+91 98765 43210' }, filters: { roles: 'Backend Engineer' }, pins: ['a'] };
    expect((await call('PUT', '/v1/profile/details', u.cookie, { details })).statusCode).toBe(200);
    const res = await call('GET', '/v1/profile/details', u.cookie);
    expect(res.json().details).toEqual(details);
    expect(res.headers['cache-control']).toBe('no-store');
    const raw = await rawRows(u.id);
    expect(raw).not.toContain('98765');
    expect(raw).not.toContain('Backend Engineer');
  });

  it('stores pipeline entries with plain status and job id, encrypted notes, and counts them with plain SQL', async () => {
    const jobId = await seedJob();
    const a = await signIn();
    const b = await signIn();
    const item = { company: 'Acme', title: 'Backend Engineer', url: 'https://acme.example/jobs/1', notes: 'Recruiter Priya said Tuesday', appliedDate: '2026-10-01T10:00:00.000Z' };
    expect((await call('PUT', `/v1/pipeline/${jobId}`, a.cookie, { item: { ...item, status: 'APPLIED' } })).statusCode).toBe(200);
    expect((await call('PUT', `/v1/pipeline/${jobId}`, b.cookie, { item: { ...item, status: 'INTERVIEWING' } })).statusCode).toBe(200);
    expect((await call('PUT', '/v1/pipeline/app_1_x', a.cookie, { item: { company: 'Elsewhere', title: 'SRE', status: 'SAVED' } })).statusCode).toBe(200);

    const list = (await call('GET', '/v1/pipeline', a.cookie)).json().items;
    expect(list).toHaveLength(2);
    expect(list.find((i: any) => i.id === jobId)).toMatchObject({ ...item, status: 'APPLIED', jobId, followedUp: false });
    expect(list.find((i: any) => i.id === 'app_1_x').jobId).toBeUndefined();

    const counts = await pool.query('SELECT status, COUNT(*)::int AS n FROM user_pipeline WHERE job_id = $1 GROUP BY status ORDER BY status', [jobId]);
    expect(counts.rows).toEqual([{ status: 'APPLIED', n: 1 }, { status: 'INTERVIEWING', n: 1 }]);
    expect(await rawRows(a.id)).not.toContain('Priya');

    // Another user's entry is not reachable, and a delete is idempotent.
    expect((await call('DELETE', `/v1/pipeline/${jobId}`, a.cookie)).statusCode).toBe(204);
    expect((await call('DELETE', `/v1/pipeline/${jobId}`, a.cookie)).statusCode).toBe(204);
    expect((await call('GET', '/v1/pipeline', a.cookie)).json().items).toHaveLength(1);
    expect((await call('GET', '/v1/pipeline', b.cookie)).json().items).toHaveLength(1);
  });

  it('refuses a bad status and a bad id', async () => {
    const u = await signIn();
    expect((await call('PUT', '/v1/pipeline/x1', u.cookie, { item: { status: 'HIRED' } })).statusCode).toBe(400);
    expect((await call('PUT', `/v1/pipeline/${'x'.repeat(65)}`, u.cookie, { item: { status: 'SAVED' } })).statusCode).toBe(400);
  });

  it('keeps the newest 24 drafts, encrypted', async () => {
    const u = await signIn();
    for (let i = 0; i < 26; i++) {
      const res = await call('PUT', '/v1/drafts', u.cookie, { draft: { key: `cover_letter:acme|role ${i}`, kind: 'cover_letter', company: 'Acme', title: `Role ${i}`, text: `Dear team ${i}, secret-letter` } });
      expect(res.statusCode).toBe(200);
    }
    const drafts = (await call('GET', '/v1/drafts', u.cookie)).json().drafts;
    expect(drafts).toHaveLength(24);
    expect(drafts[0]).toMatchObject({ key: 'cover_letter:acme|role 25', kind: 'cover_letter', text: 'Dear team 25, secret-letter' });
    const raw = await rawRows(u.id);
    expect(raw).not.toContain('secret-letter');
    expect(raw).not.toContain('acme|role');
  });

  it('deletes one draft by its key, only the caller\'s own', async () => {
    const a = await signIn();
    const b = await signIn();
    for (const u of [a, b]) await call('PUT', '/v1/drafts', u.cookie, { draft: { key: 'cover_letter:acme|dev', kind: 'cover_letter', text: 'Hi' } });
    expect((await call('DELETE', `/v1/drafts?key=${encodeURIComponent('cover_letter:acme|dev')}`, a.cookie)).statusCode).toBe(204);
    expect((await call('GET', '/v1/drafts', a.cookie)).json().drafts).toHaveLength(0);
    expect((await call('GET', '/v1/drafts', b.cookie)).json().drafts).toHaveLength(1);
  });

  it('saves answers under the normalized question, encrypted, and deletes them', async () => {
    const u = await signIn();
    expect((await call('PUT', '/v1/answers', u.cookie, { question: 'Why do you want to work here?', answer: 'Because of the payments team.' })).json())
      .toEqual({ key: 'why do you want to work here' });
    await call('PUT', '/v1/answers', u.cookie, { question: 'why do you want to work here', answer: 'Second take.' });
    const answers = (await call('GET', '/v1/answers', u.cookie)).json().answers;
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ key: 'why do you want to work here', answer: 'Second take.' });
    expect(await rawRows(u.id)).not.toContain('Second take');
    expect((await call('DELETE', `/v1/answers/${encodeURIComponent('Why do you want to work here?')}`, u.cookie)).statusCode).toBe(204);
    expect((await call('GET', '/v1/answers', u.cookie)).json().answers).toEqual([]);
  });

  it('the import adds what the account lacks and never overwrites it', async () => {
    const jobId = await seedJob();
    const other = await seedJob('Data Engineer');
    const u = await signIn();
    await call('PUT', '/v1/profile/details', u.cookie, { details: { profile: { firstName: 'Server' } } });
    await call('PUT', `/v1/pipeline/${jobId}`, u.cookie, { item: { company: 'Acme', title: 'Backend Engineer', status: 'OFFER' } });
    await pool.query("INSERT INTO user_job_scores (user_id, job_id, score, source) VALUES ($1, $2, 90, 'match')", [u.id, jobId]);

    const res = await call('POST', '/v1/account/import', u.cookie, {
      details: { profile: { firstName: 'Local' } },
      pipeline: [
        { id: jobId, company: 'Acme', title: 'Backend Engineer', status: 'SAVED' },
        { id: 'app_2_y', company: 'Beta', title: 'SRE', status: 'APPLIED', notes: 'from the browser' },
      ],
      scores: [
        { id: jobId, score: 10, verdict: 'FAIL' },
        { id: other, score: 65, verdict: 'MARGINAL', reason: 'Close; see https://evil.example.com', matches: ['SQL'], scoredAt: '2026-10-10T00:00:00.000Z' },
        { id: 'not-a-job', score: 50, verdict: 'FAIL' },
      ],
      drafts: [{ key: 'cold_email:x', kind: 'cold_email', text: 'Hi' }],
      answers: [{ question: 'Notice period?', answer: '30 days' }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ details: false, pipeline: 1, scores: 1, drafts: 1, answers: 1 });
    expect((await call('GET', '/v1/profile/details', u.cookie)).json().details).toEqual({ profile: { firstName: 'Server' } });
    const items = (await call('GET', '/v1/pipeline', u.cookie)).json().items;
    expect(items.find((i: any) => i.id === jobId).status).toBe('OFFER');
    expect(items.find((i: any) => i.id === 'app_2_y').notes).toBe('from the browser');
    const scores = (await call('GET', '/v1/scores', u.cookie)).json().scores;
    expect(scores.find((s: any) => s.id === jobId).score).toBe(90);
    expect(scores.find((s: any) => s.id === other)).toMatchObject({ score: 65, verdict: 'MARGINAL', matches: ['SQL'], scoredAt: '2026-10-10T00:00:00.000Z' });
    expect(scores.find((s: any) => s.id === other).reason).not.toContain('evil');

    // An account with nothing takes the browser's profile.
    const fresh = await signIn();
    expect((await call('POST', '/v1/account/import', fresh.cookie, { details: { profile: { firstName: 'Local' } } })).json().details).toBe(true);
  });

  it('POST /v1/ai/evaluate stores the scores in the account, and a re-run replaces them', async () => {
    const jobId = await seedJob();
    const u = await signIn();
    const evaluate = (score: number) => {
      nextReply = JSON.stringify({ results: [
        { id: jobId, score, verdict: score >= 75 ? 'PASS' : 'FAIL', reason: 'Fits the stack', matches: ['TypeScript'], gaps: ['Kubernetes'] },
        { id: 'ext-1', score: 50, verdict: 'MARGINAL', reason: 'r', matches: [], gaps: [] },
      ] });
      return aiApp.inject({
        method: 'POST', url: '/v1/ai/evaluate', headers: { cookie: u.cookie },
        payload: { profile, jobs: [{ id: jobId }, { id: 'ext-1', title: 'T', company: 'C', description: 'Posting from a job board.' }] },
      });
    };
    expect((await evaluate(80)).statusCode).toBe(200);
    const { rows } = await pool.query('SELECT job_id::text, score, verdict, matches, gaps, source FROM user_job_scores WHERE user_id = $1', [u.id]);
    // The posting that is not a CareerAgent job is scored but has nowhere to be stored.
    expect(rows).toEqual([{ job_id: jobId, score: 80, verdict: 'PASS', matches: ['TypeScript'], gaps: ['Kubernetes'], source: 'evaluate' }]);
    expect((await evaluate(40)).statusCode).toBe(200);
    const scores = (await aiApp.inject({ method: 'GET', url: '/v1/scores', headers: { cookie: u.cookie } })).json().scores;
    expect(scores).toMatchObject([{ id: jobId, score: 40, verdict: 'FAIL' }]);
  });

  it('account deletion keeps the synced rows until the purge removes every one', async () => {
    const jobId = await seedJob();
    const u = await signIn();
    await call('PUT', '/v1/profile/details', u.cookie, { details: { profile } });
    await call('PUT', `/v1/pipeline/${jobId}`, u.cookie, { item: { company: 'Acme', title: 'T', status: 'APPLIED', notes: 'n' } });
    await call('PUT', '/v1/drafts', u.cookie, { draft: { key: 'k', kind: 'resume', text: '{}' } });
    await call('PUT', '/v1/answers', u.cookie, { question: 'Q?', answer: 'A' });
    await pool.query("INSERT INTO user_job_scores (user_id, job_id, score, source) VALUES ($1, $2, 70, 'evaluate')", [u.id, jobId]);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    expect((await call('DELETE', '/v1/account', u.cookie)).statusCode).toBe(204);
    const tables = ['user_profile_details', 'user_pipeline', 'user_drafts', 'user_answers', 'user_job_scores'];
    for (const t of tables) expect((await pool.query(`SELECT 1 FROM ${t} WHERE user_id = $1`, [u.id])).rowCount, t).toBe(1);
    await pool.query(`UPDATE users SET deleted_at = NOW() - INTERVAL '91 days' WHERE id = $1`, [u.id]);
    expect(await purgeDeletedAccounts(app.log)).toEqual({ purged: 1 });
    for (const t of tables) expect((await pool.query(`SELECT 1 FROM ${t} WHERE user_id = $1`, [u.id])).rowCount, t).toBe(0);
  });

  it('the account export includes the synced data, decrypted', async () => {
    const u = await signIn();
    await call('PUT', '/v1/profile/details', u.cookie, { details: { profile } });
    await call('PUT', '/v1/pipeline/app_9', u.cookie, { item: { company: 'Acme', title: 'T', status: 'SAVED', notes: 'mine' } });
    await call('PUT', '/v1/answers', u.cookie, { question: 'Q?', answer: 'A' });
    const body = (await call('GET', '/v1/account/export', u.cookie)).json();
    expect(body.profile_details).toEqual({ profile });
    expect(body.pipeline[0]).toMatchObject({ id: 'app_9', notes: 'mine', status: 'SAVED' });
    expect(body.saved_answers[0]).toMatchObject({ question: 'Q?', answer: 'A' });
    expect(body.drafts).toEqual([]);
  });
});
