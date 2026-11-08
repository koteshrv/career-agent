import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

// resume.ts imports the rate limiter: mock what it pulls in (no database or Redis in this file).
const mockPool = { query: vi.fn(), on: vi.fn(), connect: vi.fn(), end: vi.fn() };
vi.mock('../src/db', () => ({ pool: mockPool, readPool: mockPool, bgPool: mockPool }));
vi.mock('../src/redis', () => ({ redis: { on: vi.fn(), status: 'ready' }, checkRateLimit: vi.fn(async () => true) }));

const { applyPlan, keyTerms } = await import('../src/saas/tailor');
const { normalizeResume, outlineOf, resumeText, withPlan, resumeToLatex, resumeFromProfile } = await import('../src/saas/resume');
const { applyLatex, latexOutline, latexProblem, latexToText, runPdflatex, LatexError } = await import('../src/saas/latex');

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === 'object') {
    Object.values(o).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
};

const base = deepFreeze(normalizeResume({
  name: 'Asha Rao', headline: 'Backend engineer', contact: ['asha@example.com'],
  summary: 'Backend engineer who builds billing systems.',
  skills: ['TypeScript', 'Postgres', 'Docker'],
  experience: [
    { company: 'Acme', title: 'Software Engineer', start: '2020-01', end: 'Present', bullets: [
      'Built billing APIs in TypeScript and Postgres.',
      'Cut p95 latency 40% by adding a Redis cache.',
      'Mentored two interns.',
    ] },
    { company: 'Initech', title: 'Intern', start: '2019-05', end: '2019-08', bullets: ['Wrote Kafka consumers for audit logs.'] },
  ],
  education: [{ institution: 'IIT Madras', degree: 'B.Tech', field: 'Computer Science', year: '2020' }],
  sections: [{ title: 'Projects', items: ['Open-source rate limiter in Go.'] }],
}));
const outline = outlineOf(base);
const ctx = { source: resumeText(base), jd: 'Payments engineer. TypeScript, Postgres, Kubernetes, microservices, stakeholder management.' };
const allBullets = (r: typeof base) => [...r.experience.flatMap((e) => e.bullets), ...r.sections.flatMap((s) => s.items)];

describe('applyPlan: the grounding check', () => {
  it('applies a reorder and a same-facts rewrite, and leaves the base untouched', () => {
    const before = JSON.stringify(base);
    const applied = applyPlan(outline, {
      order: { e1: ['e1.2', 'e1.1'] },
      rewrite: { 'e1.1': 'Built TypeScript and Postgres APIs for billing.' },
      skills: ['Postgres', 'TypeScript'],
    }, ctx);
    const out = withPlan(base, applied);
    expect(out.experience[0].bullets).toEqual([
      'Cut p95 latency 40% by adding a Redis cache.', 'Built TypeScript and Postgres APIs for billing.', 'Mentored two interns.',
    ]);
    expect(out.skills).toEqual(['Postgres', 'TypeScript', 'Docker']);
    expect(applied.rejected).toEqual([]);
    expect(applied.edits.map((e) => e.kind).sort()).toEqual(['order', 'rewrite', 'skills']);
    expect(JSON.stringify(base)).toBe(before);
  });

  it('rejects a rewrite that invents an employer, a metric or a JD skill, keeping the original', () => {
    const applied = applyPlan(outline, {
      rewrite: {
        'e1.1': 'Built billing APIs in TypeScript and Postgres at Google.', // employer
        'e1.2': 'Cut p95 latency 60% by adding a Redis cache.', // metric
        'e1.3': 'Mentored two interns on Kubernetes.', // skill from the posting
        'e2.1': 'Wrote Kafka consumers for audit logs across microservices.', // posting term
      },
    }, ctx);
    expect(withPlan(base, applied).experience).toEqual(base.experience);
    expect(applied.rejected.join('\n')).toMatch(/google/);
    expect(applied.rejected.join('\n')).toMatch(/number/);
    expect(applied.rejected.join('\n')).toMatch(/kubernetes/);
    expect(applied.rejected.join('\n')).toMatch(/microservices/);
    expect(applied.edits).toEqual([]);
  });

  it('rejects a rewrite that drops a named thing or a number of the original', () => {
    const applied = applyPlan(outline, { rewrite: { 'e1.1': 'Built billing APIs in TypeScript.', 'e1.2': 'Cut p95 latency by adding a Redis cache.' } }, ctx);
    expect(applied.edits).toEqual([]);
    expect(applied.rejected).toHaveLength(2);
  });

  it('rejects an invented skill and keeps every base skill; surfaces one the bullets already name', () => {
    const applied = applyPlan(outline, { skills: ['Kubernetes', 'Kafka', 'typescript'] }, ctx);
    expect(applied.skills).toEqual(['Kafka', 'TypeScript', 'Postgres', 'Docker']);
    expect(applied.rejected.join('\n')).toMatch(/Kubernetes/);
  });

  it('drops nothing: unknown, duplicate and missing ids, and a plan that is empty or garbage', () => {
    for (const plan of [{ order: { e1: ['e1.3', 'e1.3', 'x', 'e2.1'], s1: [], zz: ['e1.1'] } }, {}, null, 'nonsense', { rewrite: { 'e1.1': '' }, order: 'x' }]) {
      const out = withPlan(base, applyPlan(outline, plan, ctx));
      expect(allBullets(out).sort()).toEqual(allBullets(base).sort());
      expect(out.experience.map((e) => [e.company, e.title, e.start, e.end])).toEqual(base.experience.map((e) => [e.company, e.title, e.start, e.end]));
      expect(out.education).toEqual(base.education);
      expect(out.sections.map((s) => s.title)).toEqual(['Projects']);
      expect(out.skills.sort()).toEqual([...base.skills].sort());
    }
  });

  it('keeps the summary when the suggestion adds a number or a posting term, takes a grounded one', () => {
    expect(applyPlan(outline, { summary: 'Backend engineer with 8 years of billing systems.' }, ctx).summary).toBe(base.summary);
    expect(applyPlan(outline, { summary: 'Backend engineer with stakeholder management skills.' }, ctx).summary).toBe(base.summary);
    const good = 'Backend engineer who builds billing APIs in TypeScript and Postgres.';
    expect(applyPlan(outline, { summary: good }, ctx).summary).toBe(good);
  });

  it('a rewrite much longer than the original is rejected', () => {
    const long = `Mentored two interns. ${'Mentored two interns again and again. '.repeat(5)}`;
    expect(applyPlan(outline, { rewrite: { 'e1.3': long } }, ctx).edits).toEqual([]);
  });

  it('keyTerms: names, acronyms, versions; not a capital that starts a sentence', () => {
    expect(keyTerms('Built APIs in TypeScript on AWS with node.js and C++ for p95. Then shipped')).toEqual(['apis', 'typescript', 'aws', 'node.js', 'c++', 'p95']);
  });

  it('resumeFromProfile keeps accomplishments as a section and splits descriptions into bullets', () => {
    const r = resumeFromProfile({ firstName: 'A', lastName: 'B', experiences: [{ company: 'X', role: 'Y', current: true, description: '- one\n- two' }], keyAccomplishments: ['Won a hackathon'] });
    expect(r.experience[0]).toMatchObject({ end: 'Present', bullets: ['one', 'two'] });
    expect(r.sections).toEqual([{ title: 'Achievements', items: ['Won a hackathon'] }]);
  });

  it('resumeFromProfile keeps imported sections and skips Achievements when they already have one', () => {
    const projects = { title: 'Projects', items: ['CareerAgent'] };
    expect(resumeFromProfile({ keyAccomplishments: ['Won'], sections: [projects] }).sections)
      .toEqual([{ title: 'Achievements', items: ['Won'] }, projects]);
    expect(resumeFromProfile({ keyAccomplishments: ['Won'], sections: [projects, { title: 'Honors & Awards', items: ['Won'] }] }).sections)
      .toEqual([projects, { title: 'Honors & Awards', items: ['Won'] }]);
  });
});

// A Jake's-resume-style document, the most common LaTeX resume.
const JAKE = String.raw`\documentclass[letterpaper,11pt]{article}
\usepackage{latexsym}
\usepackage[empty]{fullpage}
\usepackage{titlesec}
\usepackage[hidelinks]{hyperref}
\usepackage{enumitem}
\input{glyphtounicode}
\pdfgentounicode=1
\newcommand{\resumeItem}[1]{\item\small{{#1 \vspace{-2pt}}}}
\newcommand{\resumeSubheading}[4]{\item\begin{tabular*}{0.97\textwidth}[t]{l@{\extracolsep{\fill}}r}\textbf{#1} & #2 \\ \textit{\small#3} & \textit{\small #4} \\\end{tabular*}}
\newcommand{\resumeItemListStart}{\begin{itemize}}
\newcommand{\resumeItemListEnd}{\end{itemize}}
\begin{document}
\section{Summary}
Backend engineer who builds \textbf{billing} systems.

\section{Experience}
\begin{itemize}[leftmargin=0.15in, label={}]
  \resumeSubheading{Acme}{Jan 2020 -- Present}{Software Engineer}{Bengaluru}
  \resumeItemListStart
    \resumeItem{Built billing APIs in \textbf{TypeScript} and Postgres.}
    \resumeItem{Cut p95 latency 40\% by adding a Redis cache.}
    % \resumeItem{An old bullet, commented out.}
    \resumeItem{Mentored two interns.}
  \resumeItemListEnd
\end{itemize}

\section{Projects}
\begin{itemize}
  \item Open-source rate limiter in Go.
  \item Billing dashboard in React, see \href{https://example.com}{demo}.
\end{itemize}
\end{document}
`;

describe('LaTeX: the upload check', () => {
  it("accepts Jake's resume and our own export", () => {
    expect(latexProblem(JAKE)).toBeNull();
    expect(latexProblem(resumeToLatex(base))).toBeNull();
  });

  it.each([
    ['\\immediate\\write18{curl evil}', /write18|immediate/],
    ['\\input{/etc/passwd}', /input/],
    ['\\include{secrets}', /include/],
    ['\\csname write18\\endcsname', /csname/],
    ['\\catcode`\\@=0', /catcode/],
    ['^^5cwrite18', /\^\^/],
    ['\\pdfobj file {/proc/1/environ}', /pdfobj/],
    ['\\includegraphics{/etc/hostname}', /includegraphics/],
    ['\\begin{filecontents}{x.tex}hi\\end{filecontents}', /filecontents/],
    ['\\ExplSyntaxOn \\use:c {write}', /ExplSyntaxOn/],
    ['\\lstinputlisting{/etc/passwd}', /lstinputlisting/],
  ])('rejects %s', (body, why) => {
    const doc = `\\documentclass{article}\\begin{document}${body}\\end{document}`;
    expect(latexProblem(doc)).toMatch(why);
  });

  it('rejects a dangerous package, a path as a package, a fragment and a huge file', () => {
    expect(latexProblem(JAKE.replace('{latexsym}', '{shellesc}'))).toMatch(/shellesc/);
    expect(latexProblem(JAKE.replace('{latexsym}', '{../../x}'))).toMatch(/not allowed/);
    expect(latexProblem('\\section{Hi}')).toMatch(/complete/);
    expect(latexProblem(JAKE + '%'.repeat(100_001))).toMatch(/100 KB/);
  });
});

describe('LaTeX: tailoring inside the document', () => {
  const parsed = latexOutline(JAKE);

  it('finds the bullets (not the commented one), groups them, and the summary', () => {
    expect(parsed.outline.summary).toBe('Backend engineer who builds billing systems.');
    expect(parsed.outline.groups.map((g) => g.units.map((u) => u.text))).toEqual([
      ['Built billing APIs in TypeScript and Postgres.', 'Cut p95 latency 40% by adding a Redis cache.', 'Mentored two interns.'],
      ['Open-source rate limiter in Go.', 'Billing dashboard in React, see demo.'],
    ]);
    expect(parsed.outline.groups[0].label).toMatch(/Experience: .*Acme/);
    expect(parsed.outline.groups[1].units[1].fixed).toBe(true); // a link: kept as written
  });

  it('an empty plan returns the document byte for byte', () => {
    const applied = applyPlan(parsed.outline, {}, { source: latexToText(JAKE), jd: '' });
    expect(applyLatex(JAKE, parsed, applied)).toBe(JAKE);
  });

  it('reorders and rewrites in place, keeping the preamble, the macros, comments and bold', () => {
    const applied = applyPlan(parsed.outline, {
      order: { g1: ['g1.2'], g2: ['g2.2'] },
      rewrite: { 'g1.1': 'Built TypeScript and Postgres billing APIs.', 'g2.2': 'Billing dashboard.' },
      summary: 'Backend engineer who builds billing systems in TypeScript.',
    }, { source: latexToText(JAKE), jd: 'TypeScript' });
    const out = applyLatex(JAKE, parsed, applied);
    expect(out.slice(0, out.indexOf('\\begin{document}'))).toBe(JAKE.slice(0, JAKE.indexOf('\\begin{document}')));
    expect(out).toContain('\\resumeItem{Cut p95 latency 40\\% by adding a Redis cache.}\n    \\resumeItem{Built \\textbf{TypeScript} and Postgres billing APIs.}');
    expect(out).toContain('% \\resumeItem{An old bullet, commented out.}');
    expect(out).toContain('Backend engineer who builds \\textbf{billing} systems in TypeScript.');
    // The link bullet is locked: it moved first, unchanged.
    expect(out).toMatch(/\\item Billing dashboard in React, see \\href\{https:\/\/example.com\}\{demo\}.\n {2}\\item Open-source rate limiter in Go./);
    expect(latexProblem(out)).toBeNull();
  });

  it('a rewrite with LaTeX specials is escaped', () => {
    const applied = applyPlan(parsed.outline, { rewrite: { 'g1.3': 'Mentored two interns & more_ $' } }, { source: latexToText(JAKE) + ' more', jd: '' });
    expect(applyLatex(JAKE, parsed, applied)).toContain('\\resumeItem{Mentored two interns \\& more\\_ \\$}');
  });

  it('an \\item that owns a nested list never moves', () => {
    const doc = String.raw`\documentclass{article}\begin{document}
\begin{itemize}
\item First.
\item Parent.
  \begin{itemize}\item Child one. \item Child two.\end{itemize}
\item Last.
\end{itemize}
\end{document}`;
    const p = latexOutline(doc);
    const groups = p.outline.groups.map((g) => g.units.map((u) => u.text));
    expect(groups).toEqual([['First.'], ['Parent.'], ['Child one.', 'Child two.'], ['Last.']]);
  });
});

let pdflatex = false;
try {
  execFileSync(process.env.LATEX_BIN || 'pdflatex', ['--version'], { stdio: 'ignore' });
  pdflatex = true;
} catch { /* not installed: compile tests are skipped */ }

describe.skipIf(!pdflatex)('LaTeX: compiling', () => {
  it("compiles Jake's resume and the tailored copy to a PDF", async () => {
    const pdf = await runPdflatex(JAKE);
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect((await runPdflatex(resumeToLatex({ ...base, template: 'india', details: ['Notice period: 30 days'] }))).subarray(0, 4).toString()).toBe('%PDF');
  }, 30_000);

  it('the engine itself refuses absolute-path reads and shell escape (the layer under latexProblem)', async () => {
    const read = String.raw`\documentclass{article}\begin{document}\input{/etc/hostname}\end{document}`;
    await expect(runPdflatex(read)).rejects.toBeInstanceOf(LatexError);
    const shell = String.raw`\documentclass{article}\begin{document}\immediate\write18{touch /tmp/ca-pwned-$$}ok\end{document}`;
    await runPdflatex(shell); // compiles, but runsystem is disabled
    expect(execFileSync('sh', ['-c', 'ls /tmp | grep -c ca-pwned || true']).toString().trim()).toBe('0');
  }, 30_000);

  it('a document that does not compile reports the TeX error', async () => {
    await expect(runPdflatex('\\documentclass{article}\\begin{document}\\undefinedmacro\\end{document}')).rejects.toThrow(/Undefined control sequence/);
  }, 30_000);
});
