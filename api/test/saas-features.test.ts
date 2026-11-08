import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import webpush from 'web-push';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { lastMatchRun } from '../src/saas/matching';
import { autofillCacheKey, forgetPromotedRules, normalizeLabel } from '../src/saas/ai';
import { resetGeminiPool } from '../src/saas/gemini-pool';
import { getUsage } from '../src/saas/credits';
import { deleteAccount } from '../src/saas/auth';
import { decrypt, encrypt, pruneDocuments, signV4 } from '../src/saas/storage';

const ORIGIN = 'http://localhost:5173';
/** POST /v1/cron/match answers 202 and works in the background: waits for that run and returns its counts as json(). */
const cronMatch = async () => {
  const res = await app.inject({ method: 'POST', url: '/v1/cron/match', headers: CRON });
  const result = await lastMatchRun;
  return { statusCode: res.statusCode, json: () => result };
};
const CRON = { 'x-cron-token': 'cron-secret' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const storageDir = mkdtempSync(path.join(tmpdir(), 'ca-storage-'));
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << >>\n%%EOF\n');

// ---------------------------------------------------------------- fakes

// Gemini answers with `geminiReply(prompt, body)`; every request body is kept. Discord alerts are recorded.
let geminiBodies: any[] = [];
let geminiUrls: string[] = [];
let geminiReply: (prompt: string) => object;
let alerts: string[] = [];
// Telegram's sendMessage calls; `telegramStatus` is what it answers.
let telegramSent: any[] = [];
let telegramStatus = 200;

function stubFetch() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    if (String(url).startsWith('https://discord.test/')) {
      alerts.push(body.content);
      return new Response('', { status: 204 });
    }
    if (String(url).startsWith('https://api.telegram.org/')) {
      telegramSent.push({ url: String(url), ...body });
      return Response.json({ ok: telegramStatus === 200 }, { status: telegramStatus });
    }
    geminiBodies.push(body);
    geminiUrls.push(String(url));
    const prompt: string = body.contents[0].parts[0].text;
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(geminiReply(prompt)) }] } }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
    });
  });
}

// ---------------------------------------------------------------- helpers

async function signIn(plan: 'free' | 'pro' | 'plus' = 'free'): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [
    `u${randomBytes(6).toString('hex')}@example.com`,
  ]);
  const id = rows[0].id;
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), id]);
  if (plan !== 'free') {
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end)
       VALUES ($1, 'razorpay', $2, $3, 'active', 'month', 'INR', $4, NOW() + INTERVAL '20 days')`,
      [id, `sub_${id}`, plan, plan === 'plus' ? 149 : 249]
    );
  }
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

const json = (method: string, url: string, cookie: string | null, payload?: object, headers: Record<string, string> = {}) =>
  app.inject({
    method: method as any, url, payload: payload === undefined ? undefined : JSON.stringify(payload),
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers },
  });
const get = (url: string, cookie?: string | null, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { ...(cookie ? { cookie } : {}), ...headers } });

/** A multipart upload built by the platform's own FormData. */
async function upload(url: string, cookie: string | null, file: Buffer | null, fields: Record<string, string> = {}, type = 'application/pdf', headers: Record<string, string> = { origin: ORIGIN }, filename = 'My Resume.pdf') {
  const form = new FormData();
  if (file) form.set('file', new Blob([new Uint8Array(file)], { type }), filename);
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const req = new Request('http://x/', { method: 'POST', body: form });
  return app.inject({
    method: 'POST', url, payload: Buffer.from(await req.arrayBuffer()),
    headers: { 'content-type': req.headers.get('content-type')!, ...(cookie ? { cookie } : {}), ...headers },
  });
}

const storedFiles = () => (existsSync(storageDir) ? readdirSync(storageDir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()) : []);
const putProfile = (cookie: string, profile: object) => json('PUT', '/v1/profile', cookie, profile);

beforeAll(async () => {
  await app.ready();
  config.cronToken = 'cron-secret';
  process.env.GEMINI_API_KEY = 'test-only-not-a-key';
  process.env.STORAGE_DIR = storageDir;
});

afterAll(() => {
  rmSync(storageDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await pool.query('TRUNCATE users, subscriptions, jobs, autofill_label_cache, push_subscriptions CASCADE');
  const counters = await redis.keys('ratelimit:*');
  const alertsSent = await redis.keys('ai-paused-alert:*');
  if (counters.length + alertsSent.length > 0) await redis.del(...counters, ...alertsSent);
  for (const k of ['AI_RPM_USER', 'AI_DAILY_FREE', 'AI_DAILY_PAID', 'AI_MONTHLY_TOKENS_FREE', 'AI_DAILY_BUDGET_USD', 'AI_CREDITS_FREE', 'GEMINI_MODEL_ANSWER', 'GEMINI_MODELS_ANSWER', 'RESUME_MAX_BYTES',
    'RESUME_LIMIT_FREE', 'RESUME_LIMIT_PAID', 'DOCS_KEEP_FREE', 'DISCORD_WEBHOOK_URL', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY',
    'TELEGRAM_ALERTS_BOT_TOKEN', 'TELEGRAM_ALERTS_BOT_USERNAME', 'TELEGRAM_WEBHOOK_SECRET', 'EXTENSION_STORE_URL', 'EXTENSION_ID', 'EXTENSION_VERSION']) delete process.env[k];
  rmSync(storageDir, { recursive: true, force: true });
  geminiBodies = [];
  geminiUrls = [];
  alerts = [];
  telegramSent = [];
  telegramStatus = 200;
  geminiReply = () => ({});
  stubFetch();
});

// ---------------------------------------------------------------- storage

describe('encryption and the object store', () => {
  it('round-trips through AES-256-GCM, bound to the storage key', () => {
    const blob = encrypt(PDF, 'resumes/u/1');
    expect(blob.includes(Buffer.from('%PDF'))).toBe(false);
    expect(blob.length).toBe(PDF.length + 28);
    expect(decrypt(blob, 'resumes/u/1')).toEqual(PDF);
    expect(() => decrypt(blob, 'resumes/u/2')).toThrow();
    const tampered = Buffer.from(blob);
    tampered[40] ^= 1;
    expect(() => decrypt(tampered, 'resumes/u/1')).toThrow();
  });

  it('signs S3 requests with SigV4 (the AWS documentation example)', () => {
    const headers = signV4({
      method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      headers: { Range: 'bytes=0-9' }, now: new Date('2013-05-24T00:00:00Z'),
    });
    expect(headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
      'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
    );
  });
});

describe('/v1/resumes', () => {
  it('stores an encrypted PDF on the local driver and streams it back decrypted', async () => {
    const u = await signIn('free');
    const res = await upload('/v1/resumes', u.cookie, PDF, { text: 'Asha Rao, backend engineer' });
    expect(res.statusCode).toBe(200);
    const { resume } = res.json();
    expect(resume).toMatchObject({ id: expect.any(String), name: 'My Resume', filename: 'My Resume.pdf', content_type: 'application/pdf', size: PDF.length, is_primary: true, has_data: false });

    const files = storedFiles();
    expect(files).toHaveLength(1);
    expect(readFileSync(path.join(files[0].parentPath, files[0].name)).includes(Buffer.from('%PDF'))).toBe(false);
    const row = (await pool.query('SELECT text, sha256, storage_key FROM resumes WHERE id = $1', [resume.id])).rows[0];
    expect(row).toEqual({ text: 'Asha Rao, backend engineer', sha256: createHash('sha256').update(PDF).digest('hex'), storage_key: `resumes/${u.id}/${resume.id}` });

    const file = await get(`/v1/resumes/${resume.id}/file`, u.cookie);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toContain('attachment; filename="My Resume.pdf"');
    expect(file.rawPayload).toEqual(PDF);

    expect((await get('/v1/resumes', u.cookie)).json()).toEqual({ resumes: [{ ...resume }] });
    // Someone else's resume is not found, and nothing works signed out.
    const other = await signIn('free');
    expect((await get(`/v1/resumes/${resume.id}/file`, other.cookie)).statusCode).toBe(404);
    expect((await get('/v1/resumes')).statusCode).toBe(401);
  });

  it('accepts a missing text field, and only real PDFs within the size limit', async () => {
    const u = await signIn('pro');
    const ok = await upload('/v1/resumes', u.cookie, PDF);
    expect(ok.statusCode).toBe(200);
    expect((await pool.query('SELECT text FROM resumes WHERE user_id = $1', [u.id])).rows).toEqual([{ text: null }]);

    // A PDF content-type does not make it a PDF: the magic bytes decide.
    const fake = await upload('/v1/resumes', u.cookie, Buffer.from('<html>not a pdf</html>'));
    expect(fake.statusCode).toBe(415);
    expect(fake.json().code).toBe('not_pdf');
    expect((await upload('/v1/resumes', u.cookie, PDF, {}, 'text/html')).json().code).toBe('not_pdf');
    expect((await upload('/v1/resumes', u.cookie, null, { text: 'x' })).statusCode).toBe(400);

    process.env.RESUME_MAX_BYTES = '50';
    const big = await upload('/v1/resumes', u.cookie, PDF);
    expect(big.statusCode).toBe(413);
    expect(big.json().code).toBe('file_too_large');
    expect(storedFiles()).toHaveLength(1);
  });

  it('is CSRF-checked: uploads need an allowed Origin', async () => {
    const u = await signIn('free');
    expect((await upload('/v1/resumes', u.cookie, PDF, {}, 'application/pdf', {})).statusCode).toBe(403);
    expect((await upload('/v1/resumes', u.cookie, PDF, {}, 'application/pdf', { origin: 'https://evil.example' })).statusCode).toBe(403);
  });

  it('enforces one resume limit for every plan with 409 resume_limit (10 by default)', async () => {
    const free = await signIn('free');
    process.env.RESUME_LIMIT_PAID = '2';
    for (let i = 0; i < 2; i++) expect((await upload('/v1/resumes', free.cookie, PDF)).statusCode).toBe(200);
    const over = await upload('/v1/resumes', free.cookie, PDF);
    expect(over.statusCode).toBe(409);
    expect(over.json()).toMatchObject({ code: 'resume_limit', limit: 2 });
    delete process.env.RESUME_LIMIT_PAID;
    expect((await upload('/v1/resumes', free.cookie, PDF)).statusCode).toBe(200);
    // The refused upload leaves no object behind.
    expect(storedFiles()).toHaveLength(3);
  });

  it('keeps Word, text and LaTeX bases too; a .tex must pass the LaTeX check', async () => {
    const u = await signIn('free');
    const tex = '\\documentclass{article}\\begin{document}\\section{Summary}Backend engineer.\\end{document}';
    const t = await upload('/v1/resumes', u.cookie, Buffer.from(tex), { name: 'Backend (LaTeX)' }, 'application/x-tex', { origin: ORIGIN }, 'cv.tex');
    expect(t.statusCode).toBe(200);
    expect(t.json().resume).toMatchObject({ name: 'Backend (LaTeX)', content_type: 'application/x-tex' });
    expect((await pool.query('SELECT text FROM resumes WHERE id = $1', [t.json().resume.id])).rows[0].text).toBe('Summary Backend engineer.');
    expect((await get(`/v1/resumes/${t.json().resume.id}`, u.cookie)).json().resume).toMatchObject({ tex, data: null });
    const docx = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(20)]);
    expect((await upload('/v1/resumes', u.cookie, docx, {}, 'application/octet-stream', { origin: ORIGIN }, 'cv.docx')).json().resume.content_type)
      .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const txt = await upload('/v1/resumes', u.cookie, Buffer.from('Asha Rao\nBackend engineer'), {}, 'text/plain', { origin: ORIGIN }, 'cv.txt');
    expect((await pool.query('SELECT text FROM resumes WHERE id = $1', [txt.json().resume.id])).rows[0].text).toBe('Asha Rao\nBackend engineer');
    const evil = await upload('/v1/resumes', u.cookie, Buffer.from('\\documentclass{article}\\begin{document}\\input{/etc/passwd}\\end{document}'), {}, 'text/plain', { origin: ORIGIN }, 'x.tex');
    expect(evil.json()).toMatchObject({ code: 'invalid_latex' });
    expect((await upload('/v1/resumes', u.cookie, Buffer.from('MZ'), {}, 'application/octet-stream', { origin: ORIGIN }, 'cv.exe')).statusCode).toBe(415);
    expect((await upload('/v1/resumes', u.cookie, Buffer.from('not a zip'), {}, 'application/octet-stream', { origin: ORIGIN }, 'cv.docx')).statusCode).toBe(415);
  });

  it('renames a resume and stores its structured content; tailored PDFs link to it', async () => {
    const u = await signIn('free');
    const { resume } = (await upload('/v1/resumes', u.cookie, PDF)).json();
    const renamed = await json('PATCH', `/v1/resumes/${resume.id}`, u.cookie, { name: 'Data engineering', data: { name: 'Asha', summary: 'Data engineer.' } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().resume).toMatchObject({ name: 'Data engineering', has_data: true });
    expect((await get(`/v1/resumes/${resume.id}`, u.cookie)).json().resume.data).toMatchObject({ name: 'Asha', summary: 'Data engineer.', template: 'classic' });
    expect((await json('PATCH', `/v1/resumes/${resume.id}`, u.cookie, { data: null })).json().resume).toMatchObject({ name: 'Data engineering', has_data: false });
    expect((await json('PATCH', `/v1/resumes/${resume.id}`, u.cookie, { name: '' })).statusCode).toBe(400);
    const other = await signIn('free');
    expect((await json('PATCH', `/v1/resumes/${resume.id}`, other.cookie, { name: 'x' })).statusCode).toBe(404);
    expect((await get(`/v1/resumes/${resume.id}`, other.cookie)).statusCode).toBe(404);

    const doc = await upload('/v1/documents', u.cookie, PDF, { kind: 'tailored_resume', resume_id: resume.id });
    expect(doc.json().document).toMatchObject({ resume_id: resume.id });
    // Someone else's resume id is not linked.
    expect((await upload('/v1/documents', other.cookie, PDF, { kind: 'tailored_resume', resume_id: resume.id })).json().document.resume_id).toBeNull();
  });

  it('switches the primary, and deleting removes the object and promotes another', async () => {
    const u = await signIn('pro');
    const a = (await upload('/v1/resumes', u.cookie, PDF)).json().resume;
    const b = (await upload('/v1/resumes', u.cookie, PDF)).json().resume;
    expect(b.is_primary).toBe(false);
    const set = await json('PUT', `/v1/resumes/${b.id}/primary`, u.cookie);
    expect(set.statusCode).toBe(200);
    expect(set.json().resume).toMatchObject({ id: b.id, is_primary: true });
    expect((await get('/v1/resumes', u.cookie)).json().resumes.map((r: any) => [r.id, r.is_primary])).toEqual([[b.id, true], [a.id, false]]);

    expect((await json('DELETE', `/v1/resumes/${b.id}`, u.cookie)).statusCode).toBe(204);
    expect(storedFiles()).toHaveLength(1);
    expect((await get('/v1/resumes', u.cookie)).json().resumes).toEqual([{ ...a, is_primary: true }]);
    expect((await json('DELETE', `/v1/resumes/${b.id}`, u.cookie)).statusCode).toBe(404);
    expect((await json('PUT', '/v1/resumes/not-a-uuid/primary', u.cookie)).statusCode).toBe(404);
  });

  it('a short-lived signed link fetches the file without a cookie', async () => {
    const u = await signIn('free');
    const { resume } = (await upload('/v1/resumes', u.cookie, PDF)).json();
    const link = await json('POST', `/v1/resumes/${resume.id}/file-token`, u.cookie);
    expect(link.statusCode).toBe(200);
    const { url, expiresAt } = link.json();
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(300_000);
    const pathOnly = url.replace(config.publicApiUrl, '');
    const file = await get(pathOnly);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload).toEqual(PDF);
    expect((await get(`${pathOnly}x`)).statusCode).toBe(401);
    // A link for one resume does not open another.
    const other = (await upload('/v1/resumes', (await signIn('free')).cookie, PDF)).json().resume;
    expect((await get(pathOnly.replace(resume.id, other.id))).statusCode).toBe(401);
  });

  it('account deletion keeps the resume objects until the purge removes them', async () => {
    const u = await signIn('pro');
    await upload('/v1/resumes', u.cookie, PDF, { text: 'resume text' });
    await upload('/v1/documents', u.cookie, PDF, { kind: 'cover_letter' });
    expect(storedFiles()).toHaveLength(2);
    await deleteAccount((await pool.query('SELECT id, email FROM users WHERE id = $1', [u.id])).rows[0], app.log);
    expect(storedFiles()).toHaveLength(2);
    await pool.query(`UPDATE users SET deleted_at = NOW() - INTERVAL '91 days' WHERE id = $1`, [u.id]);
    expect((await json('POST', '/v1/cron/purge-deleted', null, undefined, CRON)).json()).toEqual({ purged: 1 });
    expect(storedFiles()).toHaveLength(0);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM resumes')).rows[0].n).toBe(0);
  });
});

describe('/v1/documents', () => {
  it('keeps the newest DOCS_KEEP_* per user and expires old ones', async () => {
    const u = await signIn('free');
    const jobId = await seedJob();
    process.env.DOCS_KEEP_FREE = '2';
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await upload('/v1/documents', u.cookie, PDF, { kind: 'tailored_resume', job_id: jobId });
      expect(res.statusCode).toBe(200);
      ids.push(res.json().document.id);
    }
    const list = (await get('/v1/documents', u.cookie)).json().documents;
    expect(list.map((d: any) => d.id)).toEqual([ids[2], ids[1]]);
    expect(list[0]).toMatchObject({ kind: 'tailored_resume', job_id: jobId, expires_at: expect.any(String) });
    expect(storedFiles()).toHaveLength(2);
    expect((await get(`/v1/documents/${ids[2]}/file`, u.cookie)).rawPayload).toEqual(PDF);
    expect((await upload('/v1/documents', u.cookie, PDF, { kind: 'poem' })).statusCode).toBe(400);

    await pool.query("UPDATE documents SET created_at = now() - INTERVAL '91 days' WHERE id = $1", [ids[1]]);
    expect(await pruneDocuments(app.log)).toBe(1);
    expect((await get('/v1/documents', u.cookie)).json().documents.map((d: any) => d.id)).toEqual([ids[2]]);
    expect((await json('DELETE', `/v1/documents/${ids[2]}`, u.cookie)).statusCode).toBe(204);
    expect(storedFiles()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- AI caps

const autofill = (cookie: string | null, fields: object[], headers: Record<string, string> = {}) =>
  json('POST', '/v1/ai/autofill-map', cookie, { fields }, headers);
const answerBody = { question: 'Why do you want to work here?', job: { title: 'SDE-2', company: 'Razorpay', excerpt: 'Payments infra' } };
const answer = (cookie: string, body: object = answerBody) => json('POST', '/v1/ai/draft-answer', cookie, body);
const logRow = (userId: string, feature: string, tokens: number, cost: number, status = 'ok') =>
  pool.query(
    `INSERT INTO ai_requests (id, user_id, feature, model, tokens_in, tokens_out, cost_usd, status) VALUES (gen_random_uuid(), $1, $2, 'm', $3, 0, $4, $5)`,
    [userId, feature, tokens, cost, status]
  );

describe('AI caps', () => {
  beforeEach(() => {
    geminiReply = (prompt) => (prompt.startsWith('Answer a job application question')
      ? { answer: 'I build payment systems.', grounded: true, notes: 'From the resume' }
      : { mappings: [] });
  });

  it('per minute: 429 ai_limit scope minute with resets_at', async () => {
    process.env.AI_RPM_USER = '2';
    const u = await signIn('free');
    await putProfile(u.cookie, { headline: 'Backend engineer' });
    expect((await answer(u.cookie)).statusCode).toBe(200);
    expect((await answer(u.cookie)).statusCode).toBe(200);
    const res = await answer(u.cookie);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'ai_limit', scope: 'minute' });
    expect(Date.parse(res.json().resets_at) - Date.now()).toBeLessThanOrEqual(60_000);
    expect(res.headers['retry-after']).toBeDefined();
    expect(geminiBodies).toHaveLength(2);
  });

  it('per month: the token budget from ai_requests, excluding background matching', async () => {
    const u = await signIn('free');
    await putProfile(u.cookie, { headline: 'Backend engineer' });
    await logRow(u.id, 'background_match', 500_000, 0);
    expect((await answer(u.cookie)).statusCode).toBe(200);
    await logRow(u.id, 'ai_drafts', 1_500_000, 0);
    const res = await answer(u.cookie);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'ai_limit', scope: 'month' });
    expect(new Date(res.json().resets_at).getUTCDate()).toBe(1);
  });

  it('the global budget pauses Free and the cron, then everyone at twice it, alerting once per level', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.test/hook';
    process.env.AI_DAILY_BUDGET_USD = '10';
    const someone = await signIn('free');
    const free = await signIn('free');
    const pro = await signIn('pro');
    for (const u of [free, pro]) await putProfile(u.cookie, { headline: 'Backend engineer' });
    await logRow(someone.id, 'background_match', 0, 10.5);

    const paused = await answer(free.cookie);
    expect(paused.statusCode).toBe(503);
    expect(paused.json().code).toBe('ai_paused');
    expect((await answer(pro.cookie)).statusCode).toBe(200);
    expect((await answer(free.cookie)).statusCode).toBe(503);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('Free users and background matching');

    // The cron is not a paid manual action: it scores nothing.
    await putProfile(pro.cookie, { target_roles: ['Engineer'] });
    await seedJob({ title: 'Backend Engineer' });
    const calls = geminiBodies.length;
    expect((await cronMatch()).json().scored).toBe(0);
    expect(geminiBodies.length).toBe(calls);

    await logRow(someone.id, 'background_match', 0, 10);
    expect((await answer(pro.cookie)).statusCode).toBe(503);
    expect(alerts).toHaveLength(2);
    expect(alerts[1]).toContain('paused for everyone');
    await answer(pro.cookie);
    expect(alerts).toHaveLength(2);
  });

  it('GET /v1/ai/usage reports the month per feature and the limits', async () => {
    const u = await signIn('pro');
    await logRow(u.id, 'ai_evaluate', 300, 0);
    await logRow(u.id, 'draft_answer', 200, 0);
    await logRow(u.id, 'ai_drafts', 100, 0);
    const res = await get('/v1/ai/usage', u.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      plan: 'pro',
      usage: { credits: { used: 0, limit: 400 }, resets_at: expect.any(String) },
      by_feature: { ai_evaluate: 1, draft_answer: 1, ai_drafts: 1 },
      month_tokens: 600,
      limits: { rpm: 4, month_tokens: 10_000_000 },
      weights: { evaluate: 0.5, evaluate_bulk: 2 },
      monthly_credits: { used: 0, total: 400 },
    });
  });
});

// ---------------------------------------------------------------- autofill map

describe('POST /v1/ai/autofill-map', () => {
  it('answers EEO and consent labels itself, without the model', async () => {
    const u = await signIn('free');
    const res = await autofill(u.cookie, [
      { label: 'Gender', type: 'select', options: ['Male', 'Female', 'Decline'] },
      { label: 'Are you a protected veteran?', type: 'radio' },
      { label: 'Race / Ethnicity', type: 'select' },
      { label: 'Do you have a disability?', type: 'radio' },
      { label: 'Sexual orientation', type: 'select' },
      { label: 'I agree to the privacy policy', type: 'checkbox' },
    ]);
    expect(res.statusCode).toBe(200);
    expect(res.json().mappings.map((m: any) => m.key)).toEqual(['eeo', 'eeo', 'eeo', 'eeo', 'eeo', 'eeo']);
    expect(geminiBodies).toHaveLength(0);
  });

  it('sends only uncached labels, in one call, and caches them for everyone', async () => {
    geminiReply = () => ({
      mappings: [
        { i: 0, key: 'firstName', shape: 'text' },
        { i: 1, key: 'noticeDays', shape: 'number' },
        { i: 2, key: 'saved:why-this-company', shape: 'text' },
        { i: 3, key: 'password', shape: 'weird' },
      ],
    });
    const u = await signIn('free');
    const fields = [
      { label: 'First Name *', type: 'text' },
      { label: 'Notice period (days)', type: 'number' },
      { label: 'first   name', type: 'text' },
      { label: 'Why do you want to join us?', type: 'textarea' },
      { label: 'Secret field', type: 'text' },
      { label: 'Gender', type: 'select' },
    ];
    const res = await autofill(u.cookie, fields);
    expect(res.statusCode).toBe(200);
    expect(res.json().mappings).toEqual([
      { label: 'First Name *', key: 'firstName', shape: 'text' },
      { label: 'Notice period (days)', key: 'noticeDays', shape: 'number' },
      { label: 'first   name', key: 'firstName', shape: 'text' },
      { label: 'Why do you want to join us?', key: 'saved:why-this-company', shape: 'text' },
      { label: 'Secret field', key: 'unknown' },
      { label: 'Gender', key: 'eeo' },
    ]);
    // One call with the four distinct, non-EEO labels; JSON-only, thinking off, output capped.
    expect(geminiBodies).toHaveLength(1);
    const prompt: string = geminiBodies[0].contents[0].parts[0].text;
    const sent = JSON.parse(prompt.match(/<data>(.*)<\/data>/)![1]);
    expect(sent.map((f: any) => f.label)).toEqual(['First Name *', 'Notice period (days)', 'Why do you want to join us?', 'Secret field']);
    expect(prompt).not.toContain('Gender');
    expect(geminiBodies[0].generationConfig).toEqual({ maxOutputTokens: 4 * 40 + 100, temperature: 0.3, thinkingConfig: { thinkingLevel: 'minimal' } }); // Gemma: no JSON mode, minimal thinking level, no thinking budget
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM autofill_label_cache')).rows[0].n).toBe(4);
    expect((await pool.query("SELECT field_key FROM autofill_label_cache WHERE label = 'first name'")).rows).toEqual([{ field_key: 'firstName' }]);

    // Another user, same labels in other spellings: all cache hits, free even with the minute cap at zero.
    process.env.AI_RPM_USER = '0';
    const other = await signIn('free');
    const again = await autofill(other.cookie, [{ label: 'first name', type: 'text' }, { label: 'NOTICE PERIOD (DAYS)', type: 'number' }]);
    expect(again.statusCode).toBe(200);
    expect(again.json().mappings.map((m: any) => m.key)).toEqual(['firstName', 'noticeDays']);
    expect(geminiBodies).toHaveLength(1);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM ai_requests WHERE user_id = $1', [other.id])).rows[0].n).toBe(0);
    // An uncached label for that user does hit the cap.
    expect((await autofill(other.cookie, [{ label: 'Middle name', type: 'text' }])).json()).toMatchObject({ code: 'ai_limit', scope: 'minute' });
  });

  it('never sends identity numbers, relocation or hear-about-us to the model', async () => {
    const u = await signIn('free');
    const res = await autofill(u.cookie, [
      { label: 'Aadhaar number', type: 'text' }, { label: 'PAN', type: 'text' }, { label: 'Passport No.', type: 'text' },
      { label: 'Willing to relocate?', type: 'radio' }, { label: 'How did you hear about us?', type: 'select' },
    ]);
    expect(res.json().mappings.map((m: any) => m.key)).toEqual(['eeo', 'eeo', 'eeo', 'eeo', 'eeo']);
    expect(geminiBodies).toHaveLength(0);
  });

  it('promotes a mapping seen by enough distinct users to a rule served with the response', async () => {
    process.env.AUTOFILL_PROMOTE_SEEN = '3';
    process.env.AUTOFILL_PROMOTE_USERS = '3';
    forgetPromotedRules();
    geminiReply = () => ({ mappings: [{ i: 0, key: 'currentCompany', shape: 'text' }] });
    const f = [{ label: 'Name of the organisation you work for', type: 'text' }];
    const send = (cookie: string, platform?: string) => json('POST', '/v1/ai/autofill-map', cookie, { fields: f, ...(platform ? { platform } : {}) });
    const a = await signIn('free'), b = await signIn('free'), c = await signIn('free');
    expect((await send(a.cookie, 'workday')).json().rules).toEqual([]);
    await send(a.cookie, 'workday'); // same user again: seen grows, users does not
    forgetPromotedRules();
    expect((await send(b.cookie, 'workday')).json().rules).toEqual([]); // 2 users
    expect(geminiBodies).toHaveLength(1); // one AI call in total; the rest were cache hits
    forgetPromotedRules();
    forgetPromotedRules();
    const third = (await send(c.cookie, 'workday')).json(); // 3 users, 4 sightings: promoted, served at once
    expect(third.rules).toEqual([{ label: 'name of the organisation you work for', key: 'currentCompany' }]);
    expect(geminiBodies).toHaveLength(1);
    expect((await pool.query('SELECT platform, ftype FROM autofill_label_cache')).rows).toEqual([{ platform: 'workday', ftype: 'text' }]);
    expect(JSON.stringify((await pool.query('SELECT * FROM autofill_label_seen')).rows)).not.toContain(a.id);
    // The same label on another platform is its own pattern: AI once more.
    await send(a.cookie, 'lever');
    expect(geminiBodies).toHaveLength(2);
    forgetPromotedRules();
  });

  it('spends 0.25 credits per call that reaches the model; EEO and cached labels spend none', async () => {
    geminiReply = () => ({ mappings: [{ i: 0, key: 'firstName', shape: 'text' }] });
    const u = await signIn('free');
    const spent = async () => (await getUsage(u.id)).credits.used;
    expect((await autofill(u.cookie, [{ label: 'Gender', type: 'select' }])).statusCode).toBe(200);
    expect(await spent()).toBe(0);
    expect((await autofill(u.cookie, [{ label: 'First name', type: 'text' }, { label: 'Gender', type: 'select' }])).statusCode).toBe(200);
    expect(await spent()).toBe(0.25);
    expect((await autofill(u.cookie, [{ label: 'first name', type: 'text' }])).statusCode).toBe(200); // cache hit
    expect(await spent()).toBe(0.25);
    expect((await pool.query("SELECT credits FROM ai_requests WHERE user_id = $1 AND feature = 'autofill_map'", [u.id])).rows).toEqual([{ credits: 1 }]);

    // Out of credits: an uncached label is 402 without the model, cached and EEO labels still map.
    await pool.query('UPDATE ai_credits_used SET quarters = 40 WHERE user_id = $1', [u.id]);
    const res = await autofill(u.cookie, [{ label: 'Middle name', type: 'text' }]);
    expect(res.statusCode).toBe(402);
    expect(res.json()).toMatchObject({ code: 'out_of_credits', needed: 0.25, left: 0, resetsAt: expect.any(String) });
    expect(res.json().error).toMatch(/Upgrade/);
    expect((await autofill(u.cookie, [{ label: 'First Name', type: 'text' }, { label: 'Gender', type: 'select' }])).json().mappings.map((m: any) => m.key))
      .toEqual(['firstName', 'eeo']);
    expect(geminiBodies).toHaveLength(1);
    await putProfile(u.cookie, { headline: 'Backend engineer' });
    expect((await answer(u.cookie)).json().code).toBe('out_of_credits');
  });

  it('answers run on the Gemma chain (no JSON mode, no thinking budget); GEMINI_MODELS_ANSWER overrides it', async () => {
    geminiReply = () => ({ mappings: [{ i: 0, key: 'email', shape: 'text' }] });
    const u = await signIn('free');
    expect((await autofill(u.cookie, [{ label: 'Email address', type: 'email' }])).statusCode).toBe(200);
    expect(geminiUrls[0]).toContain('/models/gemma-4-26b-a4b-it:generateContent');
    expect(geminiBodies[0].generationConfig.responseMimeType).toBeUndefined();
    expect(geminiBodies[0].generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'minimal' }); // 26b only
    process.env.GEMINI_MODELS_ANSWER = 'gemma-4-31b-it';
    expect((await autofill(u.cookie, [{ label: 'Email', type: 'email' }])).statusCode).toBe(200);
    expect(geminiUrls[1]).toContain('/models/gemma-4-31b-it:generateContent');
  });

  it('parses a Gemma answer wrapped in prose or a code fence', async () => {
    const u = await signIn('free');
    vi.mocked(globalThis.fetch).mockImplementation(async () => Response.json({
      candidates: [{ content: { parts: [{ text: 'Here is the JSON:\n```json\n{"mappings":[{"i":0,"key":"email","shape":"text"}]}\n```' }] } }],
    }));
    const res = await autofill(u.cookie, [{ label: 'E-mail', type: 'email' }]);
    expect(res.statusCode).toBe(200);
    expect(res.json().mappings[0].key).toBe('email');
  });

  it('answers 503 ai_unavailable, using nothing, when every Gemini slot is exhausted', async () => {
    const u = await signIn('free');
    vi.mocked(globalThis.fetch).mockImplementation(async () => new Response('{"error":{"message":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}}', { status: 429 }));
    const res = await autofill(u.cookie, [{ label: 'Nickname', type: 'text' }]);
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('ai_unavailable');
    const logged = (await pool.query('SELECT status, credits FROM ai_requests WHERE user_id = $1', [u.id])).rows;
    expect(logged).toEqual([{ status: 'upstream_error', credits: 0 }]);
    resetGeminiPool();
  });

  it('keys the cache on the normalized label and the sorted options', () => {
    expect(normalizeLabel('  Work-Authorization?  (US) ')).toBe('work authorization us');
    const a = autofillCacheKey({ label: 'Country', type: 'select', options: ['India', 'United States'] });
    expect(autofillCacheKey({ label: 'country:', type: 'Select', options: ['united states', 'INDIA'] })).toBe(a);
    expect(autofillCacheKey({ label: 'country:', type: 'radio', options: ['united states', 'INDIA'] })).not.toBe(a);
    expect(autofillCacheKey({ label: 'Country', type: 'select', options: ['India', 'United States'] }, 'lever')).not.toBe(a);
    expect(autofillCacheKey({ label: 'Country', type: 'select', options: ['India'] })).not.toBe(a);
  });

  it('accepts the extension bearer token, without an Origin', async () => {
    const u = await signIn('free');
    const minted = await json('POST', '/v1/auth/extension-token', u.cookie);
    expect(minted.statusCode).toBe(200);
    const { token } = minted.json();
    expect(token).toMatch(/^cae_/);
    const bearer = { authorization: `Bearer ${token}` };
    const res = await app.inject({
      method: 'POST', url: '/v1/ai/autofill-map', payload: JSON.stringify({ fields: [{ label: 'Gender', type: 'select' }] }),
      headers: { 'content-type': 'application/json', origin: 'chrome-extension://abc', ...bearer },
    });
    expect(res.statusCode).toBe(200);
    expect((await get('/v1/ai/usage', null, bearer)).json().plan).toBe('free');
    const forged = await app.inject({
      method: 'POST', url: '/v1/ai/autofill-map', payload: JSON.stringify({ fields: [{ label: 'Gender', type: 'select' }] }),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}x`, cookie: u.cookie },
    });
    expect(forged.statusCode).toBe(401);
    // A bearer does not unlock cookie-only routes.
    expect((await json('PUT', '/v1/profile', null, {}, { origin: '', ...bearer })).statusCode).toBe(401);
  });
});

// ---------------------------------------------------------------- draft answer

describe('POST /v1/ai/draft-answer', () => {
  it('grounds the prompt in the stored profile and primary resume, with 400 output tokens', async () => {
    geminiReply = () => ({ answer: 'I have not worked on payments.', grounded: false, notes: 'No payments experience listed' });
    const u = await signIn('free');
    await putProfile(u.cookie, { headline: 'Backend engineer at Zeta', skills: ['Go'], min_score: 80 });
    await upload('/v1/resumes', u.cookie, PDF, { text: 'Built ledger services in Go at Zeta, 2021-2025.' });
    const res = await answer(u.cookie, { ...answerBody, max_words: 400 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ answer: 'I have not worked on payments.', grounded: false, notes: 'No payments experience listed' });
    const body = geminiBodies[0];
    const prompt: string = body.contents[0].parts[0].text;
    expect(prompt).toContain('Backend engineer at Zeta');
    expect(prompt).toContain('Built ledger services in Go at Zeta');
    expect(prompt).toContain('Never invent experience');
    expect(prompt).toContain('at most 150 words');
    expect(prompt).not.toContain('min_score');
    expect(body.generationConfig).toEqual({ maxOutputTokens: 400, temperature: 0.3, thinkingConfig: { thinkingLevel: 'minimal' } }); // 150 words, notes and JSON fit
    const log = (await pool.query('SELECT feature, credits, status FROM ai_requests WHERE user_id = $1', [u.id])).rows;
    expect(log).toEqual([{ feature: 'draft_answer', credits: 1, status: 'ok' }]);
    expect((await getUsage(u.id)).credits).toMatchObject({ used: 0.25, limit: 10 });
  });

  it('without a profile or resume says so, without the model', async () => {
    const u = await signIn('free');
    const res = await answer(u.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ answer: '', grounded: false });
    expect(geminiBodies).toHaveLength(0);
    expect((await answer(u.cookie, { question: 'x', job: { title: 'T', company: 'C', excerpt: 'x'.repeat(1501) } })).statusCode).toBe(400);
  });
});

describe('POST /v1/ai/answer-form', () => {
  it('answers a whole form in one call and one charge, dropping unknown and duplicate numbers', async () => {
    geminiReply = () => ({ answers: [{ n: 1, a: 'Yes' }, { n: 2, a: '30 days' }, { n: 2, a: 'dup' }, { n: 9, a: 'unasked' }] });
    const u = await signIn('free');
    await putProfile(u.cookie, { headline: 'Backend engineer at Zeta', skills: ['Go'] });
    const res = await json('POST', '/v1/ai/answer-form', u.cookie, {
      questions: [{ n: 1, q: 'Do you have 3 years of Azure?', options: ['Yes', 'No'] }, { n: 2, q: 'Notice period?' }],
      job: { title: 'SDE', company: 'Gruve' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ answers: [{ n: 1, a: 'Yes' }, { n: 2, a: '30 days' }], credits: 0.25 });
    expect(geminiBodies).toHaveLength(1);
    expect(geminiBodies[0].contents[0].parts[0].text).toContain('Backend engineer at Zeta');
    expect((await getUsage(u.id)).credits).toMatchObject({ used: 0.25 });
  });

  it('without a profile or resume says so, without the model; rejects an empty list', async () => {
    const u = await signIn('free');
    const ask = (questions: object[]) => json('POST', '/v1/ai/answer-form', u.cookie, { questions, job: { title: 'T', company: 'C' } });
    expect((await ask([{ n: 1, q: 'x' }])).json()).toMatchObject({ answers: [], credits: 0 });
    expect(geminiBodies).toHaveLength(0);
    expect((await ask([])).statusCode).toBe(400);
  });
});

describe('POST /v1/ai/score-page', () => {
  const page = { url: 'https://example.com/careers/123', title: 'SDE', company: 'Gruve', description: 'Build services in Go and Azure. '.repeat(20) };
  it('scores a page we do not hold for 0.5 credit, stores it, and check then finds it', async () => {
    geminiReply = () => ({ results: [{ id: 'page', score: 72, verdict: 'PASS', reason: 'Fits', matches: ['Go'], gaps: ['Kubernetes'] }] });
    const u = await signIn('pro');
    await putProfile(u.cookie, { headline: 'Backend engineer', skills: ['Go'] });
    expect((await json('POST', '/v1/ai/score-page', u.cookie, { ...page, check: true })).json()).toEqual({ found: false, credits: 0 });
    expect(geminiBodies).toHaveLength(0);
    const res = await json('POST', '/v1/ai/score-page', u.cookie, page);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ found: true, cached: false, credits: 0.5, result: { score: 72, verdict: 'MARGINAL', gaps: ['Kubernetes'] } });
    expect((await getUsage(u.id)).credits).toMatchObject({ used: 0.5 });
    const { rows } = await pool.query('SELECT score, company, description FROM user_page_scores WHERE user_id = $1', [u.id]);
    expect(rows).toEqual([{ score: 72, company: 'Gruve', description: page.description.trim() }]);
    expect((await json('POST', '/v1/ai/score-page', u.cookie, { ...page, check: true })).json()).toMatchObject({ found: true, cached: true, credits: 0, result: { score: 72 } });
  });

  it('shows a score the account already holds without a model call', async () => {
    const u = await signIn('pro');
    const { computeJobFingerprint } = await import('../src/app');
    const { rows: [j] } = await pool.query(
      `INSERT INTO jobs (id, title, company, url, job_fingerprint) VALUES (gen_random_uuid(), 'SDE', 'Gruve', $1, $2) RETURNING id::text`, [page.url, computeJobFingerprint(page.url)]);
    await pool.query(`INSERT INTO user_job_scores (user_id, job_id, score, verdict, reason, matches, gaps, source) VALUES ($1, $2, 81, 'PASS', 'Strong', '["Go"]', '[]', 'match')`, [u.id, j.id]);
    const res = await json('POST', '/v1/ai/score-page', u.cookie, { ...page, check: true });
    expect(res.json()).toMatchObject({ found: true, cached: true, credits: 0, result: { score: 81 } });
    expect(geminiBodies).toHaveLength(0);
  });

  it('finds the score of a job opened from the dashboard by its job id', async () => {
    const u = await signIn('pro');
    const { rows: [j] } = await pool.query(
      `INSERT INTO jobs (id, title, company, url, job_fingerprint) VALUES (gen_random_uuid(), 'SDE', 'Gruve', 'https://example.com/x', 'fp-dash') RETURNING id::text`);
    await pool.query(`INSERT INTO user_job_scores (user_id, job_id, score, verdict, reason, matches, gaps, source) VALUES ($1, $2, 77, 'PASS', 'Ok', '[]', '[]', 'match')`, [u.id, j.id]);
    const res = await json('POST', '/v1/ai/score-page', u.cookie, { ...page, url: `https://careeragent.fyi/jobs/${j.id}`, check: true });
    expect(res.json()).toMatchObject({ found: true, cached: true, result: { score: 77 } });
  });

  it('refuses a second evaluation of the same page while one is running, so it is charged once', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { headline: 'Backend engineer', skills: ['Go'] });
    const { rows: [j] } = await pool.query(
      `INSERT INTO jobs (id, title, company, url, job_fingerprint) VALUES (gen_random_uuid(), 'SDE', 'Gruve', $1, $2) RETURNING id::text`, [page.url, computeJobFingerprint(page.url)]);
    await redis.set(`score-page:${u.id}:${j.id}`, '1', 'EX', 60); // another evaluation of this job is in flight
    const res = await json('POST', '/v1/ai/score-page', u.cookie, page);
    expect(res.statusCode).toBe(409);
    expect(geminiBodies).toHaveLength(0);
    expect((await getUsage(u.id)).credits).toMatchObject({ used: 0 });
    await redis.del(`score-page:${u.id}:${j.id}`);
  });

  it('refuses a page whose text could not be read, before the model', async () => {
    const u = await signIn('pro');
    await putProfile(u.cookie, { headline: 'Backend engineer', skills: ['Go'] });
    expect((await json('POST', '/v1/ai/score-page', u.cookie, { ...page, description: 'short' })).statusCode).toBe(400);
    expect(geminiBodies).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- push

describe('web push', () => {
  const sub = (n: number) => ({ endpoint: `https://push.example/sub/${n}`, keys: { p256dh: 'BPx'.padEnd(40, 'a'), auth: 'authauthauth' } });

  it('serves the public key, and subscribes and unsubscribes', async () => {
    expect((await get('/v1/push/key')).json()).toEqual({ publicKey: null });
    process.env.VAPID_PUBLIC_KEY = 'BPublicKey';
    expect((await get('/v1/push/key')).json()).toEqual({ publicKey: null }); // not without the private key
    process.env.VAPID_PRIVATE_KEY = 'private';
    expect((await get('/v1/push/key')).json()).toEqual({ publicKey: 'BPublicKey' });

    const u = await signIn('free');
    expect((await json('POST', '/v1/push/subscribe', null, sub(1))).statusCode).toBe(401);
    expect((await json('POST', '/v1/push/subscribe', u.cookie, sub(1))).statusCode).toBe(204);
    expect((await json('POST', '/v1/push/subscribe', u.cookie, sub(1))).statusCode).toBe(204);
    expect((await json('POST', '/v1/push/subscribe', u.cookie, { endpoint: 'http://insecure', keys: {} })).statusCode).toBe(400);
    expect((await pool.query('SELECT user_id, endpoint FROM push_subscriptions')).rows).toEqual([{ user_id: u.id, endpoint: sub(1).endpoint }]);
    expect((await json('DELETE', '/v1/push/subscribe', u.cookie, { endpoint: sub(1).endpoint })).statusCode).toBe(204);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(0);
  });

  it('the match cron sends one push per user with the new matches, and drops gone subscriptions', async () => {
    process.env.VAPID_PUBLIC_KEY = 'BPublicKey';
    process.env.VAPID_PRIVATE_KEY = 'private';
    const sent: { endpoint: string; payload: any }[] = [];
    vi.spyOn(webpush, 'sendNotification').mockImplementation(async (s: any, payload: any) => {
      sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload) });
      if (s.endpoint.endsWith('/2')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      return { statusCode: 201, body: '', headers: {} };
    });
    geminiReply = (prompt) => {
      const jobs = JSON.parse(prompt.match(/Jobs:\n<data>(.*?)<\/data>/s)![1]);
      return { results: jobs.map((j: any) => ({ id: j.id, score: j.title.includes('SDE-2') ? 88 : j.title.includes('Backend') ? 81 : 40, verdict: 'PASS', reason: 'r' })) };
    };
    const u = await signIn('pro');
    const quiet = await signIn('pro');
    await putProfile(u.cookie, { target_roles: ['SDE', 'Backend', 'Engineer'], min_score: 75, push_enabled: true });
    await putProfile(quiet.cookie, { target_roles: ['SDE', 'Backend', 'Engineer'], min_score: 75 });
    await json('POST', '/v1/push/subscribe', u.cookie, sub(1));
    await json('POST', '/v1/push/subscribe', u.cookie, sub(2));
    await json('POST', '/v1/push/subscribe', quiet.cookie, sub(3));
    await seedJob({ company: 'Razorpay', title: 'SDE-2' });
    await seedJob({ company: 'Zeta', title: 'Backend Developer' });
    await seedJob({ company: 'Acme', title: 'QA Engineer' });

    const res = await cronMatch();
    expect(res.json()).toMatchObject({ users: 2, scored: 6 });
    // One notification per subscription of the opted-in user, none for the other.
    expect(sent.map((s) => s.endpoint).sort()).toEqual([sub(1).endpoint, sub(2).endpoint]);
    expect(sent[0].payload).toEqual({
      title: 'CareerAgent', body: '2 new matches ≥ 75: Razorpay SDE-2 (88), Zeta Backend Developer (81)', url: `${config.webAppUrl}/matches`,
    });
    const left = (await pool.query('SELECT endpoint, last_ok_at IS NOT NULL AS ok FROM push_subscriptions ORDER BY endpoint')).rows;
    expect(left).toEqual([{ endpoint: sub(1).endpoint, ok: true }, { endpoint: sub(3).endpoint, ok: false }]);

    // Nothing new on the next run: no push.
    sent.length = 0;
    await cronMatch();
    expect(sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- telegram

describe('Telegram alerts', () => {
  const SECRET = 'hook-secret_123';
  const enable = () => {
    process.env.TELEGRAM_ALERTS_BOT_TOKEN = '123:bot-token';
    process.env.TELEGRAM_ALERTS_BOT_USERNAME = '@CareerAgentAlertsBot';
    process.env.TELEGRAM_WEBHOOK_SECRET = SECRET;
  };
  const update = (text: string, chatId = 4242, extra: object = {}) => ({
    update_id: 1, message: { message_id: 1, text, chat: { id: chatId, type: 'private' }, from: { id: chatId, username: 'asha' }, ...extra },
  });
  // Telegram posts without an Origin; the webhook needs neither a session nor one.
  const hook = (body: object, secret = SECRET, header: string | null = SECRET) =>
    app.inject({
      method: 'POST', url: `/v1/telegram/webhook/${secret}`, payload: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(header === null ? {} : { 'x-telegram-bot-api-secret-token': header }) },
    });
  const link = async (cookie: string) => {
    const res = await json('POST', '/v1/telegram/link', cookie);
    expect(res.statusCode).toBe(200);
    const url = new URL(res.json().url);
    expect(`${url.origin}${url.pathname}`).toBe('https://t.me/CareerAgentAlertsBot');
    return url.searchParams.get('start')!;
  };
  const links = async () => (await pool.query('SELECT user_id, chat_id::text, username FROM telegram_links ORDER BY user_id')).rows;

  it('POST /v1/telegram/link is Pro-only and needs the bot configured', async () => {
    const free = await signIn('free');
    const plus = await signIn('plus');
    const pro = await signIn('pro');
    expect((await json('POST', '/v1/telegram/link', null)).statusCode).toBe(401);
    expect((await json('POST', '/v1/telegram/link', pro.cookie)).statusCode).toBe(503);
    enable();
    for (const u of [free, plus]) {
      const res = await json('POST', '/v1/telegram/link', u.cookie);
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('upgrade_required');
    }
    const code = await link(pro.cookie);
    expect(code).toMatch(/^[A-Za-z0-9_-]{24}$/);
    // Stored hashed, for 15 minutes.
    expect(await redis.get(`telegram-link:${code}`)).toBeNull();
    const key = `telegram-link:${sha(code)}`;
    expect(await redis.get(key)).toBe(pro.id);
    expect(await redis.ttl(key)).toBeGreaterThan(890);
    expect((await get('/v1/telegram/link', pro.cookie)).json()).toEqual({ available: true, linked: false, blocked: false, username: null, linked_at: null });
  });

  it('checks the webhook secret in the path and the header', async () => {
    enable();
    for (const [secret, header] of [['wrong', SECRET], [SECRET, 'wrong'], [SECRET, null]] as const) {
      expect((await hook(update('/stop'), secret, header)).statusCode).toBe(404);
    }
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    expect((await hook(update('/stop'), '', '')).statusCode).toBe(404);
  });

  it('/start <code> links the chat once; /stop and DELETE unlink it', async () => {
    enable();
    const u = await signIn('pro');
    const code = await link(u.cookie);

    expect((await hook(update('/start not-a-code'))).json().text).toMatch(/expired/);
    const res = await hook(update(`/start ${code}`));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ method: 'sendMessage', chat_id: 4242, text: "Connected. You'll get CareerAgent match alerts here." });
    expect(await links()).toEqual([{ user_id: u.id, chat_id: '4242', username: 'asha' }]);
    expect((await get('/v1/telegram/link', u.cookie)).json()).toMatchObject({ linked: true, username: 'asha' });
    // One use only.
    expect((await hook(update(`/start ${code}`, 999))).json().text).toMatch(/expired/);
    // Groups and non-text updates are ignored.
    expect((await hook(update(`/start ${await link(u.cookie)}`, -100, { chat: { id: -100, type: 'group' } }))).statusCode).toBe(204);
    expect((await hook({ update_id: 2, edited_message: {} })).statusCode).toBe(204);

    expect((await hook(update('/stop'))).json().text).toMatch(/^Disconnected/);
    expect(await links()).toEqual([]);

    await hook(update(`/start ${await link(u.cookie)}`));
    expect(await links()).toHaveLength(1);
    expect((await json('DELETE', '/v1/telegram/link', u.cookie)).statusCode).toBe(204);
    expect(await links()).toEqual([]);
  });

  const scoreBy = (map: Record<string, number>) => {
    geminiReply = (prompt) => {
      const jobs = JSON.parse(prompt.match(/Jobs:\n<data>(.*?)<\/data>/s)![1]);
      const hit = (t: string) => Object.entries(map).find(([k]) => t.includes(k))?.[1] ?? 40;
      return { results: jobs.map((j: any) => ({ id: j.id, score: hit(j.title), verdict: 'PASS', reason: `Fits <${j.title}> & more` })) };
    };
  };
  const prep = async (plan: 'pro' | 'free' | 'plus' = 'pro', profile: object = {}) => {
    enable();
    const u = await signIn(plan);
    await putProfile(u.cookie, { target_roles: ['SDE', 'Backend', 'Engineer'], min_score: 75, ...profile });
    if (plan === 'pro') await hook(update(`/start ${await link(u.cookie)}`));
    return u;
  };

  it('sends a linked Pro user one escaped alert per new match, once, and keeps the link when the bot is blocked', async () => {
    scoreBy({ 'SDE-2': 88, Backend: 81 });
    const u = await prep();
    const other = await signIn('pro');
    await putProfile(other.cookie, { target_roles: ['SDE', 'Backend', 'Engineer'], min_score: 75 });
    await seedJob({ company: 'Razorpay', title: 'SDE-2', location: 'Bengaluru', apply_url: 'https://razorpay.com/apply?a=1&b=2' });
    await seedJob({ company: 'Zeta', title: 'Backend Developer' });
    await seedJob({ company: 'Acme', title: 'QA Engineer' });

    expect((await cronMatch()).json()).toMatchObject({ users: 2, scored: 6 });
    // Two matches, three or fewer: one message each; the QA job is under min_score.
    expect(telegramSent).toHaveLength(2);
    const first = telegramSent[0];
    expect(first).toMatchObject({ url: 'https://api.telegram.org/bot123:bot-token/sendMessage', chat_id: '4242', parse_mode: 'HTML' });
    expect(first.text).toContain('<b>SDE-2</b>\nRazorpay · Bengaluru\nMatch 88/100: Fits');
    expect(first.text).toContain('Fits &lt;SDE-2&gt; &amp; more');
    expect(first.text).not.toMatch(/<SDE-2>/);
    expect(first.text).toContain('>Open on CareerAgent</a> · <a href="https://razorpay.com/apply?a=1&amp;b=2">Apply</a>');
    expect(first.text).toMatch(new RegExp(`href="${config.webAppUrl}/jobs/[0-9a-f-]{36}"`));
    expect(telegramSent[1].text).toContain('Zeta');
    expect((await pool.query('SELECT count(*)::int n FROM telegram_alerts WHERE user_id = $1', [u.id])).rows[0].n).toBe(2);

    // A new job only alerts about itself; the earlier ones are never sent again.
    telegramSent = [];
    await seedJob({ company: 'Kite', title: 'SDE-2 Platform' });
    await cronMatch();
    expect(telegramSent).toHaveLength(1);
    expect(telegramSent[0].text).toContain('Kite');

    // The user blocked the bot: Telegram answers 403, the link stays but is blocked, and nothing more is sent.
    telegramStatus = 403;
    await seedJob({ company: 'Blocked Co', title: 'SDE-2 Infra' });
    await cronMatch();
    expect(telegramSent).toHaveLength(2);
    expect(await links()).toHaveLength(1);
    expect((await get('/v1/telegram/link', u.cookie)).json()).toMatchObject({ linked: true, blocked: true });
    telegramStatus = 200;
    telegramSent = [];
    await seedJob({ company: 'After Co', title: 'SDE-2 Data' });
    await cronMatch();
    expect(telegramSent).toHaveLength(0);
    // Connecting again clears it.
    await hook(update(`/start ${await link(u.cookie)}`));
    expect((await get('/v1/telegram/link', u.cookie)).json()).toMatchObject({ linked: true, blocked: false });
  });

  it("a pass stored as 'basic' (sold as Pro before 0067) links Telegram and gets instant alerts, before and after the migration", async () => {
    scoreBy({ 'SDE-2': 88 });
    enable();
    const u = await signIn('free');
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end, cancel_at_period_end, once)
       VALUES ($1, 'razorpay', $2, 'basic', 'active', 'month', 'INR', 149, NOW() + INTERVAL '20 days', TRUE, TRUE)`, [u.id, `order_${u.id}`]
    );
    await putProfile(u.cookie, { target_roles: ['SDE'], min_score: 75 });
    await hook(update(`/start ${await link(u.cookie)}`));
    // Migration 0067, twice: idempotent.
    const migration = readFileSync(path.join(__dirname, '../migrations/0067_single_pro_plan.sql'), 'utf8');
    for (let i = 0; i < 2; i++) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(migration);
        await client.query('COMMIT');
      } finally { client.release(); }
    }
    expect((await pool.query('SELECT plan FROM subscriptions WHERE user_id = $1', [u.id])).rows).toEqual([{ plan: 'pro' }]);
    expect((await get('/v1/auth/session', u.cookie)).json().subscription).toMatchObject({ plan: 'pro', status: 'active' });
    expect((await link(u.cookie))).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect((await json('POST', '/v1/telegram/test', u.cookie)).statusCode).toBe(204);
    telegramSent = [];

    await seedJob({ company: 'Razorpay', title: 'SDE-2' });
    expect((await cronMatch()).json()).toMatchObject({ users: 1 });
    expect(telegramSent).toHaveLength(1);
    expect(telegramSent[0]).toMatchObject({ chat_id: '4242' });
    expect(telegramSent[0].text).toContain('Razorpay');
  });

  it('sends nothing to free or plus users, users under their min_score or users who turned instant alerts off', async () => {
    scoreBy({ 'SDE-2': 88 });
    enable();
    const off = await prep('pro', { telegram_instant: false });
    const high = await prep('pro', { min_score: 95 });
    // A free account that somehow has a link row (a lapsed Pro) gets nothing either.
    const free = await signIn('free');
    await putProfile(free.cookie, { target_roles: ['SDE'], min_score: 75 });
    await pool.query('INSERT INTO telegram_links (user_id, chat_id) VALUES ($1, 777)', [free.id]);
    // A plus account also gets nothing (instant alerts require pro entitlement)
    const plus = await signIn('plus');
    await putProfile(plus.cookie, { target_roles: ['SDE'], min_score: 75 });
    await pool.query('INSERT INTO telegram_links (user_id, chat_id) VALUES ($1, 888)', [plus.id]);
    process.env.MATCH_ALL_USERS = 'true';
    try {
      await seedJob({ company: 'Razorpay', title: 'SDE-2' });
      await cronMatch();
    } finally { delete process.env.MATCH_ALL_USERS; }
    expect(telegramSent).toHaveLength(0);
    expect(off.id && high.id).toBeTruthy();
  });

  it('groups more than three new matches into one message', async () => {
    scoreBy({ SDE: 90 });
    await prep();
    for (let i = 1; i <= 5; i++) await seedJob({ company: `Co${i}`, title: `SDE-${i}` });
    await cronMatch();
    expect(telegramSent).toHaveLength(1);
    expect(telegramSent[0].text).toMatch(/^<b>5 new job matches<\/b>/);
    expect(telegramSent[0].text.match(/<a href=/g)).toHaveLength(5);
    expect((await pool.query('SELECT count(*)::int n FROM telegram_alerts')).rows[0].n).toBe(5);
  });

  it('stops at the per-hour limit without queueing the skipped alert', async () => {
    scoreBy({ SDE: 90 });
    process.env.TELEGRAM_ALERTS_PER_HOUR = '2';
    try {
      await prep();
      for (let run = 1; run <= 3; run++) {
        await seedJob({ company: `Co${run}`, title: `SDE-${run}` });
        await cronMatch();
      }
    } finally { delete process.env.TELEGRAM_ALERTS_PER_HOUR; }
    expect(telegramSent).toHaveLength(2);
    expect((await pool.query('SELECT count(*)::int n FROM telegram_alerts')).rows[0].n).toBe(2);
  });

  it('POST /v1/telegram/test sends a test message, Pro and linked only, and reports a blocked bot', async () => {
    enable();
    const free = await signIn('free');
    expect((await json('POST', '/v1/telegram/test', free.cookie)).statusCode).toBe(403);
    const plus = await signIn('plus');
    expect((await json('POST', '/v1/telegram/test', plus.cookie)).statusCode).toBe(403);
    const pro = await signIn('pro');
    expect((await json('POST', '/v1/telegram/test', pro.cookie)).json().code).toBe('not_linked');
    await hook(update(`/start ${await link(pro.cookie)}`));
    expect((await json('POST', '/v1/telegram/test', pro.cookie)).statusCode).toBe(204);
    expect(telegramSent[0]).toMatchObject({ chat_id: '4242', parse_mode: 'HTML' });
    telegramStatus = 403;
    const res = await json('POST', '/v1/telegram/test', pro.cookie);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('telegram_blocked');
    expect((await json('POST', '/v1/telegram/test', pro.cookie)).json().code).toBe('telegram_blocked');
  });

  it('goes with the account', async () => {
    enable();
    const u = await signIn('pro');
    await hook(update(`/start ${await link(u.cookie)}`));
    await pool.query('DELETE FROM users WHERE id = $1', [u.id]);
    expect(await links()).toEqual([]);
  });
});

describe('GET /v1/config', () => {
  it('is public and cacheable, with the extension id by default and storeUrl only when set', async () => {
    let res = await get('/v1/config');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.json()).toEqual({ extension: { id: 'flinemhgajjplodcfjnplecffnilcnoi' } });
    process.env.EXTENSION_STORE_URL = 'https://chromewebstore.google.com/detail/x';
    process.env.EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
    process.env.EXTENSION_VERSION = '1.4.0';
    res = await get('/v1/config');
    expect(res.json()).toEqual({ extension: { storeUrl: 'https://chromewebstore.google.com/detail/x', id: 'abcdefghijklmnopabcdefghijklmnop', version: '1.4.0' } });
  });
});

// ---------------------------------------------------------------- open_to

describe('profile open_to', () => {
  it('validates, fills defaults and normalizes', async () => {
    const u = await signIn('free');
    const res = await putProfile(u.cookie, { open_to: { relocate_countries: ['de', 'DE', 'sg'] } });
    expect(res.json().profile.open_to).toEqual({ india: true, remote: 'india', relocate_countries: ['DE', 'SG'] });
    for (const bad of [{ open_to: { remote: 'mars' } }, { open_to: { relocate_countries: ['DEU'] } }, { open_to: { relocate_countries: Array(21).fill('DE') } }]) {
      expect((await putProfile(u.cookie, bad)).statusCode).toBe(400);
    }
  });

  it('the matcher scores jobs in India, remote jobs open to the region, and onsite jobs in relocation countries', async () => {
    geminiReply = (prompt) => {
      const jobs = JSON.parse(prompt.match(/Jobs:\n<data>(.*?)<\/data>/s)![1]);
      return { results: jobs.map((j: any) => ({ id: j.id, score: 80, verdict: 'PASS', reason: 'r' })) };
    };
    const jobs = {
      inOnsite: await seedJob({ title: 'Engineer IN', country_code: 'IN', workplace_type: 'onsite', location: 'Pune' }),
      inByCity: await seedJob({ title: 'Engineer Bengaluru', location: 'Bengaluru', workplace_type: 'hybrid' }),
      usOnsite: await seedJob({ title: 'Engineer US', country_code: 'US', workplace_type: 'onsite' }),
      deOnsite: await seedJob({ title: 'Engineer DE', country_code: 'DE', workplace_type: 'onsite' }),
      deRemote: await seedJob({ title: 'Engineer DE remote', country_code: 'DE', workplace_type: 'remote' }),
      remoteAny: await seedJob({ title: 'Engineer anywhere', workplace_type: 'remote' }),
      remoteEu: await seedJob({ title: 'Engineer EU', workplace_type: 'remote', structured_metadata: { remote_region: 'EU' } }),
      remoteApac: await seedJob({ title: 'Engineer APAC', workplace_type: 'remote', structured_metadata: { remote_region: 'APAC' } }),
      remoteIn: await seedJob({ title: 'Engineer IN remote', workplace_type: 'remote', country_code: 'IN' }),
    };
    const scored = async (open_to: object) => {
      await pool.query('DELETE FROM user_job_scores');
      const u = await signIn('pro');
      await putProfile(u.cookie, { target_roles: ['Engineer'], open_to });
      await cronMatch();
      const { rows } = await pool.query('SELECT job_id FROM user_job_scores WHERE user_id = $1', [u.id]);
      const ids = new Set(rows.map((r) => r.job_id));
      await pool.query('DELETE FROM users WHERE id = $1', [u.id]);
      return Object.entries(jobs).filter(([, id]) => ids.has(id)).map(([k]) => k).sort();
    };
    expect(await scored({ relocate_countries: ['DE'] })).toEqual(['deOnsite', 'inByCity', 'inOnsite', 'remoteAny', 'remoteIn'].sort());
    expect(await scored({ remote: 'apac' })).toEqual(['inByCity', 'inOnsite', 'remoteAny', 'remoteApac', 'remoteIn'].sort());
    expect(await scored({ india: false, remote: 'worldwide' })).toEqual(['deRemote', 'remoteAny', 'remoteApac', 'remoteEu', 'remoteIn'].sort());
    expect(await scored({ india: false, remote: 'none' })).toEqual([]);
  });

  it('GET /v1/jobs takes several countries', async () => {
    await seedJob({ title: 'A', country_code: 'IN' });
    await seedJob({ title: 'B', country_code: 'DE' });
    await seedJob({ title: 'C', country_code: 'US' });
    const testJwt = (app as any).jwt.sign({ human: true }, { expiresIn: '1h' });
    const titles = async (qs: string) =>
      (await get(`/v1/jobs?${qs}`, null, { authorization: `Bearer ${testJwt}` })).json().jobs.map((j: any) => j.title).sort();
    expect(await titles('country=IN,DE')).toEqual(['A', 'B']);
    expect(await titles('country=US&country=de')).toEqual(['B', 'C']);
    expect(await titles('country=US')).toEqual(['C']);
    expect((await get('/v1/jobs?country=IN,USA', null, { authorization: `Bearer ${testJwt}` })).statusCode).toBe(400);
  });
});

describe('Cheap alert pass (POST /v1/cron/alerts)', () => {
  const SECRET = 'hook-secret_123';
  const enable = () => {
    process.env.TELEGRAM_ALERTS_BOT_TOKEN = '123:bot-token';
    process.env.TELEGRAM_ALERTS_BOT_USERNAME = '@CareerAgentAlertsBot';
    process.env.TELEGRAM_WEBHOOK_SECRET = SECRET;
  };
  const update = (text: string, chatId = 4242) => ({
    update_id: 1, message: { message_id: 1, text, chat: { id: chatId, type: 'private' }, from: { id: chatId, username: 'asha' } },
  });
  const hook = (body: object) =>
    app.inject({
      method: 'POST', url: `/v1/telegram/webhook/${SECRET}`, payload: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET },
    });
  const link = async (cookie: string) => {
    const res = await json('POST', '/v1/telegram/link', cookie);
    return new URL(res.json().url).searchParams.get('start')!;
  };

  it('cheap alert pass sends alerts to Pro users without LLM calls and updates last_alert_at; Plus users are skipped', async () => {
    enable();
    telegramSent = [];
    geminiBodies = [];

    // Missing cron token is rejected (404 like other cron routes)
    const unauth = await app.inject({ method: 'POST', url: '/v1/cron/alerts' });
    expect(unauth.statusCode).toBe(404);

    // Create a Pro user with Telegram linked
    const pro = await signIn('pro');
    await putProfile(pro.cookie, {
      target_roles: ['Staff Engineer', 'Architect'],
      min_score: 50,
      telegram_instant: true,
    });
    await hook(update(`/start ${await link(pro.cookie)}`, 4242));

    // Create a Plus user with Telegram linked
    const plus = await signIn('plus');
    await putProfile(plus.cookie, {
      target_roles: ['Staff Engineer', 'Architect'],
      min_score: 50,
      telegram_instant: true,
    });
    await pool.query('INSERT INTO telegram_links (user_id, chat_id) VALUES ($1, 9999)', [plus.id]);

    // Seed jobs matching the roles
    await seedJob({ company: 'Acme Corp', title: 'Staff Engineer', location: 'Bengaluru' });
    await seedJob({ company: 'Beta Corp', title: 'Principal Architect', location: 'Remote' });

    // Run the cheap alert pass
    const res = await app.inject({ method: 'POST', url: '/v1/cron/alerts', headers: CRON });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.users).toBe(1); // Only pro user evaluated
    expect(body.alerted).toBe(1);
    expect(body.jobs).toBe(2);

    // No LLM was called!
    expect(geminiBodies).toHaveLength(0);

    // Pro user received telegram alerts
    expect(telegramSent.length).toBeGreaterThan(0);
    expect(telegramSent.every((msg) => msg.chat_id === '4242')).toBe(true);

    // Pro user's last_alert_at is now set
    const { rows } = await pool.query('SELECT last_alert_at FROM user_profiles WHERE user_id = $1', [pro.id]);
    expect(rows[0].last_alert_at).not.toBeNull();

    // Running again without new jobs sends no new alerts
    telegramSent = [];
    const res2 = await app.inject({ method: 'POST', url: '/v1/cron/alerts', headers: CRON });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().alerted).toBe(0);
    expect(res2.json().jobs).toBe(0);
    expect(telegramSent).toHaveLength(0);
  });
});

