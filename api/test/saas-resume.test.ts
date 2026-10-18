import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { aiRoutes, type ModelClient, type ModelResult } from '../src/saas/ai';
import { getUsage } from '../src/saas/credits';
import { groundResume, normalizeResume, resumeRoutes } from '../src/saas/resume';

let nextReply: (prompt: string) => string;
let lastPrompt = '';
let modelCalls = 0;
const fakeModel: ModelClient = {
  async generateJson(prompt): Promise<ModelResult> {
    modelCalls++;
    lastPrompt = prompt;
    return { text: nextReply(prompt), model: 'fake-model', tokensIn: 100, tokensOut: 50 };
  },
};

const app = Fastify();
app.register(aiRoutes, { model: fakeModel });
app.register(resumeRoutes);

const profile = {
  firstName: 'Asha', lastName: 'Rao', email: 'asha@example.com', skills: ['TypeScript', 'Postgres'],
  experiences: [{ company: 'Acme', role: 'Software Engineer', startDate: '2020-01', endDate: '', current: true, description: 'Built billing APIs; cut p95 latency 40%.' }],
  education: [{ institution: 'IIT Madras', degree: 'B.Tech', fieldOfStudy: 'Computer Science', graduationYear: '2020' }],
};
const job = { title: 'Backend Engineer', company: 'Stripe', description: 'Payments APIs in TypeScript and Postgres. Kubernetes a plus.' };

async function signIn(): Promise<{ id: string; cookie: string }> {
  const { rows } = await pool.query('INSERT INTO users (email) VALUES ($1) RETURNING id', [`u${randomBytes(6).toString('hex')}@example.com`]);
  const token = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [
    createHash('sha256').update(token).digest('hex'), rows[0].id,
  ]);
  return { id: rows[0].id, cookie: `ca_session=${token}` };
}

const post = (url: string, cookie: string | null, payload: object) =>
  app.inject({ method: 'POST', url, payload, headers: cookie ? { cookie } : {} });

const tailored = (overrides: object = {}) => JSON.stringify({
  resume: {
    name: 'Asha Rao', headline: 'Backend engineer', contact: ['asha@example.com'],
    summary: 'Backend engineer building payments-grade APIs in TypeScript and Postgres.',
    skills: ['TypeScript', 'Postgres', 'Kubernetes'],
    experience: [
      { company: 'Acme', title: 'Software Engineer', start: '2020-01', end: 'Present', bullets: ['Built billing APIs in TypeScript.', 'Cut p95 latency 40%.', 'Cut costs 75%.'] },
      { company: 'Google', title: 'Staff Engineer', start: '2018', end: '2020', bullets: ['Led search.'] },
    ],
    education: [{ institution: 'Stanford', degree: 'PhD', field: 'AI', year: '2017' }],
    ...overrides,
  },
  changes: ['Moved billing work first; see https://evil.example.com'],
});

beforeAll(async () => {
  await app.ready();
});

beforeEach(() => {
  modelCalls = 0;
  nextReply = () => tailored();
});

describe('POST /v1/ai/tailor', () => {
  it('401 without a session', async () => {
    expect((await post('/v1/ai/tailor', null, { job, profile })).statusCode).toBe(401);
  });

  it('drops invented employers, skills, schools and metrics, keeps the rest, and costs two credits on Free', async () => {
    const u = await signIn();
    const res = await post('/v1/ai/tailor', u.cookie, { job, profile });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.resume.experience).toHaveLength(1);
    expect(body.resume.experience[0]).toMatchObject({ company: 'Acme', title: 'Software Engineer', start: '2020-01', end: 'Present' });
    // 40% is in the source; 75% is not.
    expect(body.resume.experience[0].bullets).toEqual(['Built billing APIs in TypeScript.', 'Cut p95 latency 40%.']);
    expect(body.resume.skills).toEqual(['TypeScript', 'Postgres']);
    // Education and contact come from the profile itself, not the model.
    expect(body.resume.education).toEqual([{ institution: 'IIT Madras', degree: 'B.Tech', field: 'Computer Science', year: '2020' }]);
    expect(body.resume.name).toBe('Asha Rao');
    expect(body.dropped.join('\n')).toMatch(/Google/);
    expect(body.dropped.join('\n')).toMatch(/Kubernetes/);
    expect(body.changes[0]).not.toMatch(/evil/);
    expect((await getUsage(u.id)).creditsUsed).toBe(2); // a tailored resume is 2 credits
    // The posting goes in as data; the source is the profile alone.
    expect(lastPrompt).toContain('Never invent');
  });

  it('uses the stored resume text when the request has no profile, and a job id from the jobs table', async () => {
    const u = await signIn();
    await pool.query(
      `INSERT INTO resumes (id, user_id, filename, content_type, size, sha256, storage_key, text, is_primary)
       VALUES (gen_random_uuid(), $1, 'r.pdf', 'application/pdf', 1, 'x', 'k', $2, TRUE)`,
      [u.id, 'Asha Rao. Software Engineer at Acme, 2020-01 to present. Built billing APIs; cut p95 latency 40%. TypeScript, Postgres. IIT Madras, B.Tech 2020.']
    );
    const { rows: [j] } = await pool.query(
      `INSERT INTO jobs (id, job_fingerprint, title, company, url, raw_description)
       VALUES (gen_random_uuid(), $1, 'Backend Engineer', 'Stripe', 'https://example.com/j/1', 'Payments APIs') RETURNING id::text AS id`, [randomBytes(16).toString('hex')]
    );
    const payload = { job_id: j.id };
    nextReply = () => tailored({ education: [{ institution: 'IIT Madras', degree: 'B.Tech', field: '', year: '2020' }] });
    const res = await post('/v1/ai/tailor', u.cookie, payload);
    expect(res.statusCode).toBe(200);
    expect(res.json().resume.education).toEqual([{ institution: 'IIT Madras', degree: 'B.Tech', field: '', year: '2020' }]);
    expect(res.json().resume.experience.map((e: any) => e.company)).toEqual(['Acme']);
  });

  it('400 no_source with neither a profile nor a resume, without calling the model', async () => {
    const u = await signIn();
    const res = await post('/v1/ai/tailor', u.cookie, { job });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('no_source');
    expect(modelCalls).toBe(0);
  });

  it('400 without a job id or description', async () => {
    const u = await signIn();
    expect((await post('/v1/ai/tailor', u.cookie, { profile })).statusCode).toBe(400);
  });

  it('a reply with nothing grounded is a refunded 502', async () => {
    const u = await signIn();
    nextReply = () => JSON.stringify({ resume: { summary: '', experience: [{ company: 'Initech', title: 'CTO', bullets: [] }] } });
    const res = await post('/v1/ai/tailor', u.cookie, { job, profile });
    expect(res.statusCode).toBe(502);
    expect((await getUsage(u.id)).creditsUsed).toBe(0);
  });
});

describe('groundResume', () => {
  it('blanks a date the source does not have and keeps a reformatted one', () => {
    const r = normalizeResume({ experience: [{ company: 'Acme', title: 'Engineer', start: 'Jan 2020', end: '2031', bullets: [] }] });
    const { resume, dropped } = groundResume(r, 'Engineer at Acme since 2020-01');
    expect(resume.experience[0]).toMatchObject({ start: 'Jan 2020', end: '' });
    expect(dropped).toEqual(['Date: 2031']);
  });
});

let typst = false;
try {
  execFileSync(process.env.TYPST_BIN || 'typst', ['--version'], { stdio: 'ignore' });
  typst = true;
} catch { /* not installed: the render tests are skipped */ }

describe.skipIf(!typst)('POST /v1/resume/render', () => {
  it('returns a PDF', async () => {
    const u = await signIn();
    const res = await post('/v1/resume/render', u.cookie, JSON.parse(tailored()).resume);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('renders Typst syntax in user text literally', async () => {
    const u = await signIn();
    const name = '#panic("injected") *Asha* $x$ = Rao';
    const res = await post('/v1/resume/render', u.cookie, {
      name,
      summary: '#read("/etc/passwd") #import "@preview/x:0.1.0": * ] ) } \\',
      experience: [{ company: '#eval("1/0")', title: '<b>', bullets: ['#sys.inputs', '`code` @ref _x_'] }],
    });
    // Evaluated, #panic would fail the compile; as text it lands in the PDF's title as written.
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    expect(res.rawPayload.toString('latin1')).toContain('*Asha* $x$ = Rao');
  });

  it('400 on an oversized field, 400 on an empty resume, 401 signed out', async () => {
    const u = await signIn();
    expect((await post('/v1/resume/render', u.cookie, { name: 'x'.repeat(500) })).statusCode).toBe(400);
    expect((await post('/v1/resume/render', u.cookie, {})).statusCode).toBe(400);
    expect((await post('/v1/resume/render', null, { name: 'Asha' })).statusCode).toBe(401);
  });
});
