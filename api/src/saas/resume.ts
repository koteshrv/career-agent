import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { checkRateLimit } from '../redis';
import { requireUserOrExtension, SaasError } from './session';

/**
 * Tailored resumes on the server: the structured resume that POST /v1/ai/tailor returns (and the web edits), the
 * check that keeps the model from inventing facts, and POST /v1/resume/render, which typesets it with Typst.
 *
 * Typst reads the resume as data (`json("data.json")`) into a fixed template, so user text is shown as text and is
 * never parsed as Typst markup. The binary comes from the API image (Dockerfile); TYPST_BIN overrides the path.
 */

export interface ResumeEntry { company: string; title: string; location: string; start: string; end: string; bullets: string[] }
export interface ResumeEducation { institution: string; degree: string; field: string; year: string }
export interface Resume {
  name: string;
  headline: string;
  contact: string[];
  summary: string;
  skills: string[];
  experience: ResumeEntry[];
  education: ResumeEducation[];
  paper: 'a4' | 'us-letter';
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const strList = (v: unknown, maxItems: number, maxLen: number) =>
  Array.isArray(v) ? v.map((x) => str(x, maxLen)).filter(Boolean).slice(0, maxItems) : [];
const objects = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').slice(0, max) : []);

/** Every field present, trimmed and capped: the one shape the template and the web rely on. */
export function normalizeResume(r: any): Resume {
  return {
    name: str(r?.name, 120),
    headline: str(r?.headline, 200),
    contact: strList(r?.contact, 8, 200),
    summary: str(r?.summary, 1500),
    skills: strList(r?.skills, 60, 80),
    experience: objects(r?.experience, 15).map((e) => ({
      company: str(e.company, 200), title: str(e.title, 200), location: str(e.location, 120),
      start: str(e.start, 40), end: str(e.end, 40), bullets: strList(e.bullets, 10, 400),
    })).filter((e) => e.company || e.title),
    education: objects(r?.education, 8).map((e) => ({
      institution: str(e.institution, 200), degree: str(e.degree, 200), field: str(e.field, 200), year: str(e.year, 20),
    })).filter((e) => e.institution),
    paper: r?.paper === 'us-letter' ? 'us-letter' : 'a4',
  };
}

// ---------------------------------------------------------------- grounding

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const numbers = (s: string) => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ''));
const PRESENT = /^(present|current|now|till date|to date|ongoing)$/i;

/**
 * Drops what the source (the profile and resume text the model was given) does not contain: an employer or title
 * (the whole entry goes), a school, a date, a contact line, a skill, and any bullet or summary carrying a number the
 * source never states. Returns the resume and a plain list of what was dropped.
 * ponytail: matching is whole-word substring on normalized text, so a reworded title ("SDE II" for "Software
 * Engineer II") is dropped too, and a date passes when its numbers are in the source. Fuzzy matching if users mind.
 */
export function groundResume(candidate: Resume, sourceText: string): { resume: Resume; dropped: string[] } {
  const source = ` ${norm(sourceText)} `;
  const sourceNumbers = new Set(numbers(sourceText));
  const dropped: string[] = [];
  const inSource = (s: string) => !!norm(s) && source.includes(` ${norm(s)} `);
  const numbersOk = (s: string) => numbers(s).every((n) => sourceNumbers.has(n));
  const dateOk = (d: string) => !d || PRESENT.test(d) || inSource(d) || (/\d{4}/.test(d) && numbersOk(d));
  const keep = (value: string, ok: boolean, what: string) => {
    if (value && !ok) dropped.push(`${what}: ${value}`);
    return ok ? value : '';
  };

  const experience = candidate.experience.flatMap((e) => {
    const bad = [e.company && !inSource(e.company) && 'employer', e.title && !inSource(e.title) && 'title'].filter(Boolean);
    if (bad.length) {
      dropped.push(`Experience entry (${bad.join(' and ')} not in your resume): ${[e.title, e.company].filter(Boolean).join(', ')}`);
      return [];
    }
    const bullets = e.bullets.filter((b) => numbersOk(b) || (dropped.push(`Bullet with a number not in your resume: ${b}`), false));
    return [{
      ...e,
      location: keep(e.location, !e.location || inSource(e.location), 'Location'),
      start: keep(e.start, dateOk(e.start), 'Date'),
      end: keep(e.end, dateOk(e.end), 'Date'),
      bullets,
    }];
  });
  const education = candidate.education.flatMap((e) => {
    if (!inSource(e.institution)) {
      dropped.push(`Education entry not in your resume: ${e.institution}`);
      return [];
    }
    return [{
      institution: e.institution,
      degree: keep(e.degree, !e.degree || inSource(e.degree), 'Degree'),
      field: keep(e.field, !e.field || inSource(e.field), 'Field of study'),
      year: keep(e.year, dateOk(e.year), 'Year'),
    }];
  });
  return {
    resume: {
      ...candidate,
      name: keep(candidate.name, !candidate.name || inSource(candidate.name), 'Name'),
      headline: keep(candidate.headline, numbersOk(candidate.headline), 'Headline'),
      contact: candidate.contact.filter((c) => inSource(c) || (dropped.push(`Contact: ${c}`), false)),
      summary: keep(candidate.summary, numbersOk(candidate.summary), 'Summary with a number not in your resume'),
      skills: candidate.skills.filter((s) => inSource(s) || (dropped.push(`Skill not in your resume: ${s}`), false)),
      experience,
      education,
    },
    dropped,
  };
}

// ---------------------------------------------------------------- rendering

/** Static: no user text is ever written into it. Everything variable comes from data.json. */
export const TEMPLATE = String.raw`#let d = json("data.json")
#let line-of(..parts) = parts.pos().filter(p => p != "").join(", ")
#set document(title: if d.name == "" { "Resume" } else { d.name }, author: d.name)
#set page(paper: d.paper, margin: (x: 1.8cm, y: 1.5cm))
#set text(font: "Libertinus Serif", size: 10.5pt, lang: "en", hyphenate: false)
#set par(leading: 0.6em, spacing: 0.8em)
#set list(indent: 0.4em, body-indent: 0.5em, spacing: 0.45em)
#show heading: it => block(above: 1.2em, below: 0.6em, text(size: 11.5pt, weight: "bold", upper(it.body)))

#if d.name != "" { align(center, text(size: 17pt, weight: "bold", d.name)) }
#if d.headline != "" { align(center, d.headline) }
#if d.contact.len() > 0 { align(center, d.contact.join("  |  ")) }

#if d.summary != "" [
  = Summary
  #d.summary
]

#if d.skills.len() > 0 [
  = Skills
  #d.skills.join(", ")
]

#if d.experience.len() > 0 [
  = Experience
  #for e in d.experience {
    block(below: 0.9em)[
      #text(weight: "bold", line-of(e.title, e.company))
      #h(1fr)
      #(e.start, e.end).filter(x => x != "").join(" – ")
      #if e.location != "" [ \ #emph(e.location)]
      #if e.bullets.len() > 0 { list(..e.bullets) }
    ]
  }
]

#if d.education.len() > 0 [
  = Education
  #for e in d.education {
    block(below: 0.7em)[
      #text(weight: "bold", e.institution)
      #h(1fr)
      #e.year
      #let detail = line-of(e.degree, e.field)
      #if detail != "" [ \ #detail]
    ]
  }
]
`;

const RENDER_TIMEOUT_MS = 20_000;
const MAX_CONCURRENT = Number(process.env.RENDER_CONCURRENCY) || 2;
let active = 0;

export class RenderUnavailable extends Error {}

/** Typesets one resume. Throws RenderUnavailable when there is no typst binary. */
export async function renderResume(resume: Resume): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'resume-'));
  try {
    await writeFile(join(dir, 'resume.typ'), TEMPLATE);
    await writeFile(join(dir, 'data.json'), JSON.stringify(resume));
    await new Promise<void>((resolve, reject) =>
      execFile(
        process.env.TYPST_BIN || 'typst',
        ['compile', '--root', dir, '--ignore-system-fonts', join(dir, 'resume.typ'), join(dir, 'out.pdf')],
        { cwd: dir, timeout: RENDER_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, env: { PATH: process.env.PATH ?? '' } },
        (err, _stdout, stderr) => {
          if (!err) return resolve();
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new RenderUnavailable('typst is not installed'));
          reject(new Error(`typst failed: ${String(stderr).slice(0, 500) || err.message}`));
        }
      )
    );
    return await readFile(join(dir, 'out.pdf'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const s = (maxLength: number) => ({ type: 'string', maxLength });
const list = (maxItems: number, maxLength: number) => ({ type: 'array', maxItems, items: s(maxLength) });
export const resumeSchema = {
  type: 'object',
  properties: {
    name: s(120), headline: s(200), contact: list(8, 200), summary: s(1500), skills: list(60, 80),
    experience: {
      type: 'array', maxItems: 15,
      items: {
        type: 'object',
        properties: { company: s(200), title: s(200), location: s(120), start: s(40), end: s(40), bullets: list(10, 400) },
      },
    },
    education: {
      type: 'array', maxItems: 8,
      items: { type: 'object', properties: { institution: s(200), degree: s(200), field: s(200), year: s(20) } },
    },
    paper: { type: 'string', enum: ['a4', 'us-letter'] },
  },
};

export async function resumeRoutes(app: FastifyInstance) {
  // Not metered (no model call), but each render is a process: a per-user limit and a small global one.
  app.post('/v1/resume/render', { bodyLimit: 64 * 1024, attachValidation: true, schema: { body: resumeSchema } }, async (request, reply) => {
    const user = await requireUserOrExtension(request);
    if (request.validationError) throw new SaasError(400, 'invalid_input', 'The resume is not valid or is too long.');
    const resume = normalizeResume(request.body);
    if (!resume.name && !resume.summary && !resume.experience.length && !resume.education.length) {
      throw new SaasError(400, 'invalid_input', 'The resume is empty.');
    }
    const perMinute = Number(process.env.RENDER_RPM_USER) || 10;
    if (!(await checkRateLimit(user.id, perMinute, 60, 'resume-render').catch(() => true))) {
      throw new SaasError(429, 'rate_limited', 'Too many PDFs at once. Wait a minute and try again.', 60);
    }
    if (active >= MAX_CONCURRENT) throw new SaasError(503, 'busy', 'The PDF service is busy. Try again in a few seconds.', 5);
    active++;
    try {
      const pdf = await renderResume(resume);
      reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'inline; filename="resume.pdf"');
      return reply.type('application/pdf').send(pdf);
    } catch (err) {
      if (err instanceof RenderUnavailable) throw new SaasError(503, 'render_unavailable', 'PDF rendering is not available on this server yet.');
      request.log.error({ err: (err as Error).message }, 'resume render failed');
      throw new SaasError(500, 'render_failed', 'The PDF could not be made. Please try again.');
    } finally {
      active--;
    }
  });
}
