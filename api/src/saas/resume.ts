import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { checkRateLimit } from '../redis';
import { requireUserOrExtension, SaasError } from './session';
import { compileLatex, escapeLatex, LatexError, latexProblem, MAX_TEX, RenderUnavailable } from './latex';
import type { Applied, Outline } from './tailor';
import { TEMPLATES, type Template, typstSource } from './resume-typst';

export { RenderUnavailable } from './latex';

/**
 * Structured resumes on the server: the shape POST /v1/ai/tailor edits and returns (and the web edits), its outline
 * for the edit plan (src/saas/tailor.ts), and the renderers: POST /v1/resume/render typesets it with Typst in one of
 * the templates in resume-typst.ts (or returns it as a .tex), POST /v1/resume/render-latex compiles a user's own LaTeX.
 *
 * Typst reads the resume as data (`json("data.json")`) into a fixed template, so user text is shown as text and is
 * never parsed as Typst markup. The binary comes from the API image (Dockerfile); TYPST_BIN overrides the path.
 */

export { TEMPLATES, type Template } from './resume-typst';
export interface ResumeEntry { company: string; title: string; location: string; start: string; end: string; bullets: string[] }
export interface ResumeEducation { institution: string; degree: string; field: string; year: string }
/** Any other section of the base resume (projects, certifications, achievements): kept whole, bullets editable. */
export interface ResumeSection { title: string; items: string[] }
export interface Resume {
  name: string;
  headline: string;
  contact: string[];
  summary: string;
  skills: string[];
  experience: ResumeEntry[];
  education: ResumeEducation[];
  sections: ResumeSection[];
  /** Optional personal lines ("Notice period: 30 days"), shown only when the user adds them. */
  details: string[];
  template: Template;
  paper: 'a4' | 'us-letter';
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const strList = (v: unknown, maxItems: number, maxLen: number) =>
  Array.isArray(v) ? v.map((x) => str(x, maxLen)).filter(Boolean).slice(0, maxItems) : [];
const objects = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').slice(0, max) : []);

const LIMITS = { entries: 20, bullets: 15, sections: 10, items: 25, skills: 80 };

const MARK = /^\s*(?:[*•·–—▪●◦‣]\s*|-\s+|\d{1,2}[.)]\s+)/;
const CONNECTOR = /^(?:and|or|to|for|of|in|on|with|by|from|the|a|an|into|across|using|via|while|which|that|as|at)\b/;
// A role inside a job ("Platform team (Aug 2024 – Present)"): its own line even between bullets.
const SUBHEAD = /(?:\b(?:19|20)\d{2}\b|\b(?:present|current)\b)[^()]*\)?\s*$/i;

/**
 * Bullets as a PDF's text gave them: one per printed line, so a wrapped bullet arrives as several ("...reducing de-",
 * "ployment time from 8+ min..."). Joined back: when the lines carry bullet marks, an unmarked line continues the one
 * before (unless it reads like a dated sub-role); without marks, only a line opening on a joining word or after a
 * hyphenated break does. Marks are dropped. ponytail: heuristic, a bullet that really starts with "and ..." after one
 * with no full stop is joined.
 */
export function joinWrapped(lines: unknown[]): string[] {
  const clean = lines.filter((l): l is string => typeof l === 'string').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const marked = clean.filter((l) => MARK.test(l)).length >= 2;
  const out: string[] = [];
  let seenMark = false;
  for (const line of clean) {
    const isMark = MARK.test(line);
    const prev = out.at(-1);
    const hyphen = prev !== undefined && /[A-Za-z]-$/.test(prev) && /^[a-z]/.test(line);
    const cont = prev !== undefined && !isMark && (
      hyphen ||
      (marked ? seenMark && !SUBHEAD.test(line) : CONNECTOR.test(line) && !/[.!?]$/.test(prev))
    );
    seenMark ||= isMark;
    const text = line.replace(MARK, '');
    if (!cont) { out.push(text); continue; }
    // "de-" + "ployment" is one word; "end-" + "to-end" keeps its hyphen.
    out[out.length - 1] = !hyphen ? `${prev} ${text}` : /^[a-z]+-/.test(text) ? prev + text : prev!.slice(0, -1) + text;
  }
  return out;
}

/** Every field present, trimmed and capped: the one shape the templates and the web rely on. */
export function normalizeResume(r: any): Resume {
  return {
    name: str(r?.name, 120),
    headline: str(r?.headline, 200),
    contact: strList(r?.contact, 8, 200),
    summary: str(r?.summary, 1500),
    skills: strList(r?.skills, LIMITS.skills, 80),
    experience: objects(r?.experience, LIMITS.entries).map((e) => ({
      company: str(e.company, 200), title: str(e.title, 200), location: str(e.location, 120),
      start: str(e.start, 40), end: str(e.end, 40), bullets: strList(joinWrapped(Array.isArray(e.bullets) ? e.bullets : []), LIMITS.bullets, 700),
    })).filter((e) => e.company || e.title),
    education: objects(r?.education, 8).map((e) => ({
      institution: str(e.institution, 200), degree: str(e.degree, 200), field: str(e.field, 200), year: str(e.year, 20),
    })).filter((e) => e.institution),
    sections: objects(r?.sections, LIMITS.sections).map((x) => ({ title: str(x.title, 80), items: strList(joinWrapped(Array.isArray(x.items) ? x.items : []), LIMITS.items, 700) }))
      .filter((x) => x.title && x.items.length),
    details: strList(r?.details, 8, 120),
    template: TEMPLATES.includes(r?.template) ? r.template : 'classic',
    paper: r?.paper === 'us-letter' ? 'us-letter' : 'a4',
  };
}

const bulletsOf = (text: unknown) => (typeof text === 'string' ? joinWrapped(text.split('\n')) : []);
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** A profile (the web's CandidateProfile) as a resume, nothing left out: what tailoring starts from without a `base`. */
export function resumeFromProfile(p: any): Resume {
  return normalizeResume({
    name: [text(p?.firstName), text(p?.lastName)].join(' '),
    headline: p?.headline,
    contact: [p?.email, p?.phone, p?.location, p?.linkedinUrl, p?.githubUrl, p?.portfolioUrl],
    summary: p?.summary,
    skills: p?.skills,
    experience: objects(p?.experiences, LIMITS.entries).map((e) => ({
      company: e.company, title: e.role, location: '', start: e.startDate, end: e.current ? 'Present' : e.endDate, bullets: bulletsOf(e.description),
    })),
    education: objects(p?.education, 8).map((e) => ({ institution: e.institution, degree: e.degree, field: e.fieldOfStudy, year: e.graduationYear })),
    // The import's other sections (projects, certifications, ...; fix/prompt-audit's sectionsOf). keyAccomplishments
    // becomes an Achievements section only when none of those already is one, else the same lines would appear twice.
    sections: [
      ...(objects(p?.sections, LIMITS.sections).some((x) => /achievement|award|accomplishment/i.test(text(x.title)))
        ? [] : [{ title: 'Achievements', items: p?.keyAccomplishments }]),
      ...objects(p?.sections, LIMITS.sections),
    ],
  });
}

/** All of a resume's text, for the grounding check. */
export const resumeText = (r: Resume) => [
  r.name, r.headline, ...r.contact, r.summary, ...r.skills,
  ...r.experience.flatMap((e) => [e.title, e.company, e.location, e.start, e.end, ...e.bullets]),
  ...r.education.flatMap((e) => [e.institution, e.degree, e.field, e.year]),
  ...r.sections.flatMap((x) => [x.title, ...x.items]),
].join('\n');

const datesOf = (e: { start: string; end: string }) => [e.start, e.end].filter(Boolean).join(' – ');

/** The parts tailoring may edit: the summary, the skills, and each role's and section's bullets. */
export function outlineOf(r: Resume): Outline {
  return {
    summary: r.summary,
    skills: r.skills,
    groups: [
      ...r.experience.map((e, i) => ({
        id: `e${i + 1}`, label: [[e.title, e.company].filter(Boolean).join(', '), datesOf(e)].filter(Boolean).join(' · '),
        units: e.bullets.map((t, j) => ({ id: `e${i + 1}.${j + 1}`, text: t })),
      })),
      ...r.sections.map((x, i) => ({ id: `s${i + 1}`, label: x.title, units: x.items.map((t, j) => ({ id: `s${i + 1}.${j + 1}`, text: t })) })),
    ].filter((g) => g.units.length),
  };
}

/** A copy of the base with the applied plan; the base is not modified. */
export function withPlan(base: Resume, applied: Applied): Resume {
  const byId = new Map(applied.groups.map((g) => [g.id, g.units.map((u) => u.text)]));
  return {
    ...base,
    contact: [...base.contact],
    summary: applied.summary,
    skills: [...applied.skills],
    experience: base.experience.map((e, i) => ({ ...e, bullets: byId.get(`e${i + 1}`) ?? [...e.bullets] })),
    education: base.education.map((e) => ({ ...e })),
    sections: base.sections.map((x, i) => ({ ...x, items: byId.get(`s${i + 1}`) ?? [...x.items] })),
    details: [...base.details],
  };
}

// ---------------------------------------------------------------- Typst

const RENDER_TIMEOUT_MS = 20_000;
const MAX_CONCURRENT = Number(process.env.RENDER_CONCURRENCY) || 2;
let active = 0;

/** Typesets one resume. Throws RenderUnavailable when there is no typst binary. */
export async function renderResume(resume: Resume): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'resume-'));
  try {
    await writeFile(join(dir, 'resume.typ'), typstSource(resume.template));
    await writeFile(join(dir, 'data.json'), JSON.stringify(resume));
    // System fonts are ignored (the same output everywhere); FONT_PATH adds Liberation Sans for the sans looks.
    const fonts = process.env.FONT_PATH ? ['--font-path', process.env.FONT_PATH] : [];
    await new Promise<void>((resolve, reject) =>
      execFile(
        process.env.TYPST_BIN || 'typst',
        ['compile', '--root', dir, '--ignore-system-fonts', ...fonts, join(dir, 'resume.typ'), join(dir, 'out.pdf')],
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

// ---------------------------------------------------------------- LaTeX export

/** The resume as a plain one-column LaTeX document (for Overleaf and the like). Every value is escaped. */
export function resumeToLatex(r: Resume): string {
  const e = escapeLatex;
  const items = (l: string[]) => (l.length ? `\\begin{itemize}\n${l.map((b) => `  \\item ${e(b)}`).join('\n')}\n\\end{itemize}\n` : '');
  const section = (title: string, body: string) => (body.trim() ? `\\section*{${e(title)}}\n${body}\n` : '');
  const india = r.template === 'india';
  const parts: Record<string, string> = {
    summary: section(india ? 'Profile Summary' : 'Summary', r.summary ? `${e(r.summary)}\n` : ''),
    skills: section(india ? 'Key Skills' : 'Skills', r.skills.length ? `${e(r.skills.join(', '))}\n` : ''),
    experience: section(india ? 'Work Experience' : 'Experience', r.experience.map((x) =>
      `\\textbf{${e([x.title, x.company].filter(Boolean).join(', '))}} \\hfill ${e(datesOf(x))}\\\\\n${x.location ? `\\textit{${e(x.location)}}\n` : ''}${items(x.bullets)}`).join('\n')),
    sections: r.sections.map((x) => section(x.title, items(x.items))).join(''),
    education: section('Education', r.education.map((x) =>
      `\\textbf{${e(x.institution)}} \\hfill ${e(x.year)}${x.degree || x.field ? `\\\\\n${e([x.degree, x.field].filter(Boolean).join(', '))}` : ''}\n`).join('\n')),
    details: section('Personal Details', items(r.details)),
  };
  const order = india ? ['summary', 'skills', 'experience', 'education', 'sections', 'details'] : ['summary', 'skills', 'experience', 'sections', 'education', 'details'];
  return `\\documentclass[10pt,${r.paper === 'us-letter' ? 'letterpaper' : 'a4paper'}]{article}
\\usepackage[margin=1.8cm]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage[utf8]{inputenc}
\\usepackage{enumitem}
\\usepackage[hidelinks]{hyperref}
\\input{glyphtounicode}
\\pdfgentounicode=1
\\setlist[itemize]{leftmargin=1.2em,itemsep=1pt,topsep=2pt}
\\setlength{\\parindent}{0pt}
\\pagestyle{empty}
\\begin{document}
\\begin{center}
${r.name ? `{\\Large\\textbf{${e(r.name)}}}\\\\\n` : ''}${r.headline ? `${e(r.headline)}\\\\\n` : ''}${e(r.contact.join('  |  '))}
\\end{center}
${order.map((k) => parts[k]).join('')}\\end{document}
`;
}

// ---------------------------------------------------------------- routes

const sch = (maxLength: number) => ({ type: 'string', maxLength });
const list = (maxItems: number, maxLength: number) => ({ type: 'array', maxItems, items: sch(maxLength) });
export const resumeSchema = {
  type: 'object',
  properties: {
    name: sch(120), headline: sch(200), contact: list(8, 200), summary: sch(1500), skills: list(LIMITS.skills, 80),
    experience: {
      type: 'array', maxItems: LIMITS.entries,
      items: {
        type: 'object',
        properties: { company: sch(200), title: sch(200), location: sch(120), start: sch(40), end: sch(40), bullets: list(LIMITS.bullets, 700) },
      },
    },
    education: {
      type: 'array', maxItems: 8,
      items: { type: 'object', properties: { institution: sch(200), degree: sch(200), field: sch(200), year: sch(20) } },
    },
    sections: {
      type: 'array', maxItems: LIMITS.sections,
      items: { type: 'object', properties: { title: sch(80), items: list(LIMITS.items, 700) } },
    },
    details: list(8, 120),
    template: { type: 'string', enum: [...TEMPLATES] },
    paper: { type: 'string', enum: ['a4', 'us-letter'] },
  },
};

export const isEmptyResume = (r: Resume) => !r.name && !r.summary && !r.experience.length && !r.education.length && !r.sections.length;

/** One render: a per-user limit and a small global one, since each is a process. */
async function rendering(userId: string, reply: FastifyReply, run: () => Promise<Buffer>) {
  const perMinute = Number(process.env.RENDER_RPM_USER) || 10;
  if (!(await checkRateLimit(userId, perMinute, 60, 'resume-render').catch(() => true))) {
    throw new SaasError(429, 'rate_limited', 'Too many PDFs at once. Wait a minute and try again.', 60);
  }
  if (active >= MAX_CONCURRENT) throw new SaasError(503, 'busy', 'The PDF service is busy. Try again in a few seconds.', 5);
  active++;
  try {
    const pdf = await run();
    reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'inline; filename="resume.pdf"');
    return reply.type('application/pdf').send(pdf);
  } catch (err) {
    if (err instanceof RenderUnavailable) throw new SaasError(503, 'render_unavailable', /busy/.test(err.message) ? 'PDF rendering is busy right now. Please try again in a moment.' : 'PDF rendering is not available on this server yet.');
    if (err instanceof LatexError) throw new SaasError(422, 'latex_error', `Your LaTeX did not compile: ${err.message}`);
    reply.log.error({ err: (err as Error).message }, 'resume render failed');
    throw new SaasError(500, 'render_failed', 'The PDF could not be made. Please try again.');
  } finally {
    active--;
  }
}

export async function resumeRoutes(app: FastifyInstance) {
  // Not metered (no model call). ?format=tex returns the same resume as a LaTeX source instead of a PDF.
  app.post('/v1/resume/render', { bodyLimit: 128 * 1024, attachValidation: true, schema: { body: resumeSchema } }, async (request, reply) => {
    const user = await requireUserOrExtension(request);
    if (request.validationError) throw new SaasError(400, 'invalid_input', 'The resume is not valid or is too long.');
    const resume = normalizeResume(request.body);
    if (isEmptyResume(resume)) throw new SaasError(400, 'invalid_input', 'The resume is empty.');
    if ((request.query as { format?: string }).format === 'tex') {
      reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'attachment; filename="resume.tex"');
      return reply.type('application/x-tex; charset=utf-8').send(resumeToLatex(resume));
    }
    return rendering(user.id, reply, () => renderResume(resume));
  });

  // The user's own LaTeX (an upload, or its tailored copy), checked and then compiled in the sandbox (src/saas/latex.ts).
  app.post('/v1/resume/render-latex', {
    bodyLimit: MAX_TEX * 4 + 1024,
    attachValidation: true,
    schema: { body: { type: 'object', required: ['tex'], properties: { tex: { type: 'string', minLength: 1, maxLength: MAX_TEX } } } },
  }, async (request, reply) => {
    const user = await requireUserOrExtension(request);
    if (request.validationError) throw new SaasError(400, 'invalid_input', 'Send the LaTeX source, at most 100 KB.');
    const { tex } = request.body as { tex: string };
    const problem = latexProblem(tex);
    if (problem) throw new SaasError(400, 'invalid_latex', problem);
    return rendering(user.id, reply, () => compileLatex(tex));
  });
}
