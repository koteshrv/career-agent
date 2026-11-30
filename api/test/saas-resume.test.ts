import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { aiRoutes, type ModelClient, type ModelResult } from '../src/saas/ai';
import { getUsage } from '../src/saas/credits';
import { normalizeResume, resumeRoutes, TEMPLATES } from '../src/saas/resume';
import { storageRoutes } from '../src/saas/storage';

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
app.register(storageRoutes);
const storageDir = mkdtempSync(join(tmpdir(), 'resume-test-'));

const profile = {
  firstName: 'Asha', lastName: 'Rao', email: 'asha@example.com', skills: ['TypeScript', 'Postgres'],
  summary: 'Backend engineer.',
  experiences: [{ company: 'Acme', role: 'Software Engineer', startDate: '2020-01', endDate: '', current: true, description: 'Built billing APIs.\nCut p95 latency 40%.\nRan on-call for payments.' }],
  education: [{ institution: 'IIT Madras', degree: 'B.Tech', fieldOfStudy: 'Computer Science', graduationYear: '2020' }],
  keyAccomplishments: ['Won the 2019 Smart India Hackathon.'],
};
const base = {
  name: 'Asha Rao', contact: ['asha@example.com'], summary: 'Backend engineer.', skills: ['TypeScript', 'Postgres', 'Redis'],
  experience: [
    { company: 'Acme', title: 'Software Engineer', start: '2020-01', end: 'Present', bullets: ['Built billing APIs in TypeScript.', 'Cut p95 latency 40%.', 'Ran on-call for payments.'] },
    { company: 'Initech', title: 'Intern', start: '2019', end: '2019', bullets: ['Wrote tests.'] },
  ],
  education: [{ institution: 'IIT Madras', degree: 'B.Tech', field: 'Computer Science', year: '2020' }],
  sections: [{ title: 'Projects', items: ['A Redis rate limiter.'] }, { title: 'Certifications', items: ['AWS Certified Developer'] }],
  template: 'india',
};
const resumeLines = [
  'Asha Rao - asha@example.com', 'Backend engineer with five years of experience building payment systems.',
  'Software Engineer at Acme, 2020 to present', 'Built billing APIs in TypeScript. Cut p95 latency 40%.', 'B.Tech Computer Science, IIT Madras, 2020',
];
const importReply = JSON.stringify({ profile: {
  firstName: 'Asha', lastName: 'Rao', email: 'asha@example.com', skills: ['TypeScript'],
  experiences: [{ company: 'Acme', role: 'Software Engineer', startDate: '2020-01', current: true, description: 'Built billing APIs in TypeScript.\nCut p95 latency 40%.' }],
  education: [{ institution: 'IIT Madras', degree: 'B.Tech', fieldOfStudy: 'Computer Science', graduationYear: '2020' }],
} });
/** A one-page PDF whose text layer is `lines` (pdftotext reads it; no xref needed, poppler rebuilds it). */
const textPdf = (lines: string[]) => Buffer.from(
  `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n` +
  `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n` +
  `4 0 obj<</Length 0>>stream\nBT /F1 11 Tf 14 TL 40 740 Td ${lines.map((l) => `(${l.replace(/[()\\]/g, '')}) Tj T*`).join(' ')} ET\nendstream endobj\n` +
  `5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R/Size 6>>\n%%EOF\n`);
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

async function uploadResume(cookie: string, body: Buffer, filename: string, name: string) {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(body)]), filename);
  form.set('name', name);
  const req = new Request('http://x/', { method: 'POST', body: form });
  const res = await app.inject({
    method: 'POST', url: '/v1/resumes', payload: Buffer.from(await req.arrayBuffer()), headers: { 'content-type': req.headers.get('content-type')!, cookie },
  });
  return res.json().resume;
}

/** A plan with one good edit of each kind and one invented one of each kind. */
const plan = JSON.stringify({
  summary: 'Backend engineer who built billing APIs in TypeScript.',
  skills: ['Postgres', 'TypeScript', 'Kubernetes'],
  order: { e1: ['e1.3', 'e1.1'] },
  rewrite: {
    'e1.1': 'Built TypeScript billing APIs.',
    'e1.2': 'Cut p95 latency 75%.', // a metric the base does not state
    'e2.1': 'Wrote tests at Google.', // an employer
    's1.1': 'A Redis rate limiter on Kubernetes.', // a skill from the posting
  },
  notes: ['Led with payments work; see https://evil.example.com'],
});

beforeAll(async () => {
  process.env.STORAGE_DIR = storageDir;
  await app.ready();
});
afterAll(() => rmSync(storageDir, { recursive: true, force: true }));

beforeEach(() => {
  modelCalls = 0;
  nextReply = () => plan;
});

describe('POST /v1/ai/tailor', () => {
  it('401 without a session', async () => {
    expect((await post('/v1/ai/tailor', null, { job, base })).statusCode).toBe(401);
  });

  it('applies the grounded edits to a copy, rejects the invented ones, drops nothing, and costs three credits', async () => {
    const u = await signIn();
    const sent = JSON.parse(JSON.stringify(base));
    const res = await post('/v1/ai/tailor', u.cookie, { job, base: sent });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.resume.experience).toEqual([
      { ...base.experience[0], location: '', bullets: ['Ran on-call for payments.', 'Built TypeScript billing APIs.', 'Cut p95 latency 40%.'] },
      { ...base.experience[1], location: '' },
    ]);
    expect(body.resume.skills).toEqual(['Postgres', 'TypeScript', 'Redis']);
    expect(body.resume.summary).toBe('Backend engineer who built billing APIs in TypeScript.');
    expect(body.resume.sections).toEqual(base.sections);
    expect(body.resume.education).toEqual(base.education);
    expect(body.resume.template).toBe('india');
    const rejected = body.rejected.join('\n');
    expect(rejected).toMatch(/Kubernetes/);
    expect(rejected).toMatch(/google/);
    expect(rejected).toMatch(/number/);
    expect(body.edits.map((e: any) => e.kind).sort()).toEqual(['order', 'rewrite', 'skills', 'summary']);
    expect(body.changes).toHaveLength(4);
    expect(body.notes[0]).not.toMatch(/evil/);
    expect(sent).toEqual(base);
    expect((await getUsage(u.id)).creditsUsed).toBe(3);
    // The model sees an outline by id and the posting as data, never asked for a whole resume.
    expect(lastPrompt).toContain('"e1.1":"Built billing APIs in TypeScript."');
    expect(lastPrompt).toContain('You answer with a plan, not a resume');
  });

  it('without a base, starts from the whole profile (accomplishments included)', async () => {
    const u = await signIn();
    nextReply = () => '{}';
    const res = await post('/v1/ai/tailor', u.cookie, { job, profile });
    expect(res.statusCode).toBe(200);
    expect(res.json().resume).toMatchObject({
      name: 'Asha Rao', experience: [{ company: 'Acme', end: 'Present', bullets: ['Built billing APIs.', 'Cut p95 latency 40%.', 'Ran on-call for payments.'] }],
      sections: [{ title: 'Achievements', items: ['Won the 2019 Smart India Hackathon.'] }],
    });
    expect(res.json().edits).toEqual([]);
  });

  it('tailors inside the user\'s own LaTeX, and refuses unsafe LaTeX before calling the model', async () => {
    const u = await signIn();
    const tex = String.raw`\documentclass{article}
\newcommand{\me}{Asha}
\begin{document}
\section{Experience}
\begin{itemize}
  \item Built billing APIs in TypeScript.
  \item Ran on-call for payments.
\end{itemize}
\end{document}`;
    nextReply = () => JSON.stringify({ order: { g1: ['g1.2'] } });
    const res = await post('/v1/ai/tailor', u.cookie, { job, tex });
    expect(res.statusCode).toBe(200);
    expect(res.json().tex).toBe(tex.replace('\\item Built billing APIs in TypeScript.\n  \\item Ran on-call for payments.', '\\item Ran on-call for payments.\n  \\item Built billing APIs in TypeScript.'));

    const bad = await post('/v1/ai/tailor', u.cookie, { job, tex: tex.replace('\\me}{Asha}', '\\me}{\\input{/etc/passwd}}') });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('invalid_latex');
    const none = await post('/v1/ai/tailor', u.cookie, { job, tex: '\\documentclass{article}\\begin{document}Hello\\end{document}' });
    expect(none.json().code).toBe('no_source');
    expect(modelCalls).toBe(1);
  });

  it('starts from a stored base resume by id, and never changes it', async () => {
    const u = await signIn();
    const pdf = await uploadResume(u.cookie, Buffer.from('%PDF-1.7\n%%EOF\n'), 'backend.pdf', 'Backend');
    const needs = await post('/v1/ai/tailor', u.cookie, { job, resume_id: pdf.id });
    expect(needs.statusCode).toBe(422); // no text layer (a scan): plain message, nothing spent
    expect(needs.json().code).toBe('unreadable');
    expect(modelCalls).toBe(0);
    await app.inject({ method: 'PATCH', url: `/v1/resumes/${pdf.id}`, payload: { data: base }, headers: { cookie: u.cookie } });
    const before = (await pool.query('SELECT data, name, size FROM resumes WHERE id = $1', [pdf.id])).rows[0];
    const res = await post('/v1/ai/tailor', u.cookie, { job, resume_id: pdf.id });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ resume_id: pdf.id, resume: { sections: base.sections } });
    expect((await pool.query('SELECT data, name, size FROM resumes WHERE id = $1', [pdf.id])).rows[0]).toEqual(before);

    const tex = await uploadResume(u.cookie, Buffer.from('\\documentclass{article}\\begin{document}\\begin{itemize}\\item Built billing APIs in TypeScript.\\item Ran on-call.\\end{itemize}\\end{document}'), 'cv.tex', 'LaTeX');
    nextReply = () => JSON.stringify({ order: { g1: ['g1.2'] } });
    const t = await post('/v1/ai/tailor', u.cookie, { job, resume_id: tex.id });
    expect(t.json().tex).toContain('\\item Ran on-call.\\item Built billing APIs in TypeScript.');
    const other = await signIn();
    expect((await post('/v1/ai/tailor', other.cookie, { job, resume_id: tex.id })).statusCode).toBe(404);
  });

  it('reads a text PDF on the server at upload, structures it on the first tailoring request, and saves the sections', async () => {
    const u = await signIn();
    const pdf = await uploadResume(u.cookie, textPdf(resumeLines), 'asha.pdf', 'Asha');
    const stored = (await pool.query('SELECT text, data FROM resumes WHERE id = $1', [pdf.id])).rows[0];
    expect(stored.text).toContain('Software Engineer at Acme');
    expect(stored.data).toBeNull();
    nextReply = (prompt) => (prompt.includes('Extract a candidate profile') ? importReply : plan);
    const res = await post('/v1/ai/tailor', u.cookie, { job, resume_id: pdf.id });
    expect(res.statusCode).toBe(200);
    expect(modelCalls).toBe(2);
    expect(res.json().resume.experience[0].company).toBe('Acme');
    const saved = (await pool.query('SELECT data FROM resumes WHERE id = $1', [pdf.id])).rows[0].data;
    expect(saved.experience[0]).toMatchObject({ company: 'Acme', title: 'Software Engineer' });
    expect((await app.inject({ method: 'GET', url: '/v1/resumes', headers: { cookie: u.cookie } })).json().resumes[0].has_data).toBe(true);
  });

  it('POST /v1/ai/resume-structure fills a PDF uploaded without text, is a no-op once filled, and 404s for others', async () => {
    const u = await signIn();
    const pdf = await uploadResume(u.cookie, textPdf(resumeLines), 'asha.pdf', 'Asha');
    await pool.query('UPDATE resumes SET text = NULL WHERE id = $1', [pdf.id]); // an older row with no text
    nextReply = () => importReply;
    const res = await post('/v1/ai/resume-structure', u.cookie, { resume_id: pdf.id });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ resume_id: pdf.id, has_data: true });
    expect(modelCalls).toBe(1);
    expect((await pool.query('SELECT text FROM resumes WHERE id = $1', [pdf.id])).rows[0].text).toContain('Acme');
    await post('/v1/ai/resume-structure', u.cookie, { resume_id: pdf.id });
    expect(modelCalls).toBe(1);
    const other = await signIn();
    expect((await post('/v1/ai/resume-structure', other.cookie, { resume_id: pdf.id })).statusCode).toBe(404);
    const blank = await uploadResume(u.cookie, Buffer.from('%PDF-1.7\n%%EOF\n'), 'scan.pdf', 'Scan');
    const bad = await post('/v1/ai/resume-structure', u.cookie, { resume_id: blank.id });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().code).toBe('unreadable');
    expect(modelCalls).toBe(1);
    expect((await getUsage(u.id)).creditsUsed).toBe(0.5);
  });

  it('400 no_source with nothing to tailor, 400 without a job, both without calling the model', async () => {
    const u = await signIn();
    const res = await post('/v1/ai/tailor', u.cookie, { job });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('no_source');
    expect((await post('/v1/ai/tailor', u.cookie, { base })).statusCode).toBe(400);
    expect(modelCalls).toBe(0);
  });

  it('a reply that is not a plan is a refunded 502', async () => {
    const u = await signIn();
    nextReply = () => 'Sure! Here is your resume.';
    const res = await post('/v1/ai/tailor', u.cookie, { job, base });
    expect(res.statusCode).toBe(502);
    expect((await getUsage(u.id)).creditsUsed).toBe(0);
  });
});

const available = (bin: string) => {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(!available(process.env.TYPST_BIN || 'typst'))('POST /v1/resume/render', () => {
  it.each(TEMPLATES)('renders the %s template to a PDF with selectable text', async (template) => {
    const u = await signIn();
    const res = await post('/v1/resume/render', u.cookie, { ...base, template, details: ['Notice period: 30 days'] });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    if (available('pdftotext')) {
      const text = execFileSync('pdftotext', ['-', '-'], { input: res.rawPayload }).toString();
      expect(text).toContain('Cut p95 latency 40%.');
      expect(text).toContain('AWS Certified Developer');
      expect(text).toContain('Notice period: 30 days');
    }
  });

  it('renders Typst syntax in user text literally', async () => {
    const u = await signIn();
    const name = '#panic("injected") *Asha* $x$ = Rao';
    const res = await post('/v1/resume/render', u.cookie, {
      name,
      summary: '#read("/etc/passwd") #import "@preview/x:0.1.0": * ] ) } \\',
      experience: [{ company: '#eval("1/0")', title: '<b>', bullets: ['#sys.inputs', '`code` @ref _x_'] }],
      sections: [{ title: '#panic()', items: ['#read("/etc/passwd")'] }],
    });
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

describe('POST /v1/resume/render?format=tex and /v1/resume/render-latex', () => {
  it('exports the resume as escaped LaTeX that passes the upload check', async () => {
    const u = await signIn();
    const res = await post('/v1/resume/render?format=tex', u.cookie, { ...base, summary: 'C# & 100% $ {x}' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('C\\# \\& 100\\% \\$ \\{x\\}');
    expect(res.body).toContain('\\section*{Certifications}');
    const check = await post('/v1/resume/render-latex', u.cookie, { tex: res.body });
    expect([200, 503]).toContain(check.statusCode); // 503: no LaTeX set up here
  });

  it('refuses unsafe LaTeX with 400, and is 503 when no LaTeX compiler is set up', async () => {
    const u = await signIn();
    const bad = await post('/v1/resume/render-latex', u.cookie, { tex: '\\documentclass{article}\\begin{document}\\immediate\\write18{id}\\end{document}' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('invalid_latex');
    const prev = process.env.LATEX_LOCAL;
    delete process.env.LATEX_LOCAL;
    const off = await post('/v1/resume/render-latex', u.cookie, { tex: '\\documentclass{article}\\begin{document}Hi\\end{document}' });
    expect(off.statusCode).toBe(503);
    if (prev !== undefined) process.env.LATEX_LOCAL = prev;
  });

  it.skipIf(!available('pdflatex'))('compiles a document in the sandbox, and reports a TeX error as 422', async () => {
    const u = await signIn();
    process.env.LATEX_LOCAL = '1';
    try {
      const ok = await post('/v1/resume/render-latex', u.cookie, { tex: '\\documentclass{article}\\begin{document}Hi\\end{document}' });
      expect(ok.statusCode).toBe(200);
      expect(ok.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
      const broken = await post('/v1/resume/render-latex', u.cookie, { tex: '\\documentclass{article}\\begin{document}\\oops\\end{document}' });
      expect(broken.statusCode).toBe(422);
      expect(broken.json().message ?? broken.json().error).toMatch(/Undefined control sequence/);
    } finally {
      delete process.env.LATEX_LOCAL;
    }
  }, 30_000);
});

describe('normalizeResume', () => {
  it('fills every field, keeps extra sections and an unknown template becomes classic', () => {
    const r = normalizeResume({ sections: [{ title: 'Projects', items: [' a ', ''] }, { title: '', items: ['x'] }], template: 'fancy' });
    expect(r).toMatchObject({ sections: [{ title: 'Projects', items: ['a'] }], details: [], template: 'classic', paper: 'a4' });
  });
});
