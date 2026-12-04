import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

// resume.ts imports the rate limiter: mock what it pulls in (no database or Redis in this file).
const mockPool = { query: vi.fn(), on: vi.fn(), connect: vi.fn(), end: vi.fn() };
vi.mock('../src/db', () => ({ pool: mockPool, readPool: mockPool, bgPool: mockPool }));
vi.mock('../src/redis', () => ({ redis: { on: vi.fn(), status: 'ready' }, checkRateLimit: vi.fn(async () => true) }));

const { applyPlan, keyTerms } = await import('../src/saas/tailor');
const fxModule = await import('./tailor.fixtures');
const { normalizeResume, outlineOf, resumeText, withPlan, resumeToLatex, resumeFromProfile } = await import('../src/saas/resume');
const { createServer } = await import('node:http');
const { applyDeterministicLatexFixes, applyLatex, latexOutline, latexProblem, latexToText, runPdflatex, LatexError } = await import('../src/saas/latex');
const { applyTexLineFixes, ensureCompilableTex } = await import('../src/saas/latexRepair');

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
const ctx = { source: resumeText(base), jd: 'Payments engineer\nTypeScript, Postgres, Kubernetes, microservices, stakeholder management.' };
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

describe('applyPlan: posting wording the base evidences', () => {
  const { fixtures, outlineOf: fxOutline, sourceOf } = fxModule;
  const run = (f: (typeof fixtures)[number]) => applyPlan(fxOutline(f), f.plan, { source: sourceOf(f), jd: f.jd });

  it('accepts every evidenced rewrite on the fixtures and the summary, and rejects every invented one', () => {
    let applied = 0, proposed = 0;
    for (const f of fixtures) {
      const a = run(f);
      const done = new Set(a.edits.filter((e) => e.kind === 'rewrite').map((e) => e.before));
      const byId = new Map(fxOutline(f).groups.flatMap((g) => g.units.map((u) => [u.id, u.text] as const)));
      for (const id of f.good) expect(done.has(byId.get(id)!), `${f.name} ${id}`).toBe(true);
      for (const id of f.bad) expect(done.has(byId.get(id)!), `${f.name} ${id}`).toBe(false);
      expect(a.edits.some((e) => e.kind === 'summary'), `${f.name} summary`).toBe(f.summaryOk);
      applied += done.size;
      proposed += Object.keys(f.plan.rewrite ?? {}).length;
    }
    expect(proposed).toBe(22);
    expect(applied).toBe(14); // was 1 of 22 (and no summary) when any posting-only word was refused
  });

  it('REST services -> REST APIs is allowed; an API claim with no REST/endpoint in the base is not', () => {
    const mk = (text: string) => ({ summary: '', skills: [], groups: [{ id: 'e1', label: 'x', units: [{ id: 'e1.1', text }] }] });
    const jd = { jd: 'Engineer\nREST APIs' };
    const ok = applyPlan(mk('Built REST services for billing.'), { rewrite: { 'e1.1': 'Built REST APIs for billing.' } }, { source: 'Built REST services for billing.', ...jd });
    expect(ok.edits.map((e) => e.after)).toEqual(['Built REST APIs for billing.']);
    const no = applyPlan(mk('Built billing tools for finance.'), { rewrite: { 'e1.1': 'Built billing APIs for finance.' } }, { source: 'Built billing tools for finance.', ...jd });
    expect(no.edits).toEqual([]);
  });

  it('still rejects invented tools (even lowercase), numbers, employers, seniority and soft claims', () => {
    const f = fixtures[0];
    const o = fxOutline(f);
    const ctxf = { source: sourceOf(f), jd: f.jd };
    for (const text of [
      'Built REST services in Node.js and Postgres for order processing on kubernetes.', // lowercase tool from the posting
      'Built REST services in Node.js and Postgres for order processing on Terraform.', // tool nowhere
      'Built REST services in Node.js and Postgres for order processing at Stripe.', // employer
      'Built REST services in Node.js and Postgres for 500 orders.', // number
      'Led stakeholder management while building REST services in Node.js and Postgres.', // soft claim
    ]) expect(applyPlan(o, { rewrite: { 'e1.1': text } }, ctxf).edits, text).toEqual([]);
    const sum = (s: string) => applyPlan(o, { summary: s }, ctxf).edits.length;
    expect(sum('Senior backend engineer building REST APIs in Node.js and Postgres.')).toBe(0); // seniority from the title
    expect(sum('Backend engineer with 9 years building REST APIs in Node.js.')).toBe(0); // number
    expect(sum('Backend engineer building REST APIs on AWS and Kubernetes.')).toBe(0); // tools
    expect(sum('Payments backend engineer building REST APIs in Node.js and Postgres.')).toBe(1); // the title's role word
  });

  it('keeps the base and every bullet on the fixtures', () => {
    for (const f of fixtures) {
      const o = fxOutline(f);
      const before = JSON.stringify(o);
      const a = run(f);
      expect(JSON.stringify(o)).toBe(before);
      expect(a.groups.flatMap((g) => g.units.map((u) => u.id)).sort()).toEqual(o.groups.flatMap((g) => g.units.map((u) => u.id)).sort());
      expect(f.skills.every((s) => a.skills.includes(s))).toBe(true);
    }
  });
});

describe('LaTeX splicing and auto-repair', () => {
  it('never produces \itemLanguages when rewriting \item\textbf{Languages} bullets and preserves \& in bold headings', () => {
    const doc = String.raw`\documentclass{article}\begin{document}
\section*{Technical Skills}
\begin{itemize}
\item\textbf{Languages}{: Python, SQL}
\item\textbf{Cloud \& DevOps}{: Docker, Kubernetes}
\end{itemize}
\end{document}`;
    const parsed = latexOutline(doc);
    const applied = applyPlan(parsed.outline, {
      rewrite: {
        'g1.1': 'Python, SQL, TypeScript',
        'g1.2': 'Cloud & DevOps: Kubernetes, Docker',
      },
    }, { source: `${latexToText(doc)} TypeScript`, jd: 'TypeScript Kubernetes' });
    const out = applyLatex(doc, parsed, applied);
    expect(out).not.toMatch(/\\item[A-Za-z]/);
    expect(out).toContain('\\item Python, SQL, TypeScript');
    expect(out).toContain('\\item\\textbf{Cloud \\& DevOps}: Kubernetes, Docker');
  });

  it('applyDeterministicLatexFixes splits \itemLanguages while respecting custom macros, standard item macros, and comments', () => {
    const dirty = String.raw`\documentclass{article}
\newcommand{\itemCustom}[1]{\item #1}
\begin{document}
\begin{itemize}
\itemLanguages{: Python, SQL}
\itemCustom{Kept custom macro}
\itemsep0em
% \itemCommented should not change
\itembuilt lowercase glued
\end{itemize}
\end{document}`;
    const fixed = applyDeterministicLatexFixes(dirty, 'Undefined control sequence. (line 9: \\itembuilt)');
    expect(fixed).toContain('\\item Languages{: Python, SQL}');
    expect(fixed).toContain('\\itemCustom{Kept custom macro}');
    expect(fixed).toContain('\\begin{itemize}');
    expect(fixed).toContain('\\itemsep0em');
    expect(fixed).toContain('% \\itemCommented should not change');
    expect(fixed).toContain('\\item built lowercase glued');
  });

  it('applyTexLineFixes applies line-range and find/replace edits cleanly', () => {
    const tex = 'line1\nline2\nline3\nline4';
    expect(applyTexLineFixes(tex, [
      { start_line: 2, end_line: 2, replace: 'FIXED2' },
      { start_line: 4, end_line: 4, replace: 'FIXED4' },
    ])).toBe('line1\nFIXED2\nline3\nFIXED4');
    expect(applyTexLineFixes(tex, [{ find: 'line3', replace: 'THREE' }])).toBe('line1\nline2\nTHREE\nline4');
  });

  it('ensureCompilableTex repairs deterministic and AI-fixable LaTeX errors against the compile worker and rejects unsafe edits', async () => {
    const prevUrl = process.env.LATEX_URL;
    const srv = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks).toString('utf8');
      if (body.includes('\\itemLanguages')) {
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Undefined control sequence. (line 5: \\itemLanguages)' }));
        return;
      }
      if (/100%/.test(body)) {
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Runaway argument? (line 5: 100%)' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/pdf' });
      res.end(Buffer.from('%PDF-1.4 mock'));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    try {
      const addr = srv.address() as { port: number };
      process.env.LATEX_URL = `http://127.0.0.1:${addr.port}`;

      // Deterministic fix requires 0 model calls.
      const aiCalls = vi.fn(async () => null);
      const detDoc = '\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n\\itemLanguages: Python\n\\end{itemize}\n\\end{document}';
      const detRes = await ensureCompilableTex(detDoc, { callModel: aiCalls });
      expect(detRes.compiled).toBe(true);
      expect(detRes.fixed).toBe(true);
      expect(detRes.tex).toContain('\\item Languages: Python');
      expect(aiCalls).not.toHaveBeenCalled();

      // Pass 1 returns unsafe \input -> rejected; Pass 2 returns valid escaped % fix -> accepted & compiles!
      const badEscapeDoc = '\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n\\item Cut latency 100% across distributed microservices.\n\\end{itemize}\n\\end{document}';
      let attempt = 0;
      const aiRes = await ensureCompilableTex(badEscapeDoc, {
        callModel: async () => {
          attempt++;
          if (attempt === 1) {
            return JSON.stringify({ reply: 'Unsafe', fixes: [{ start_line: 4, end_line: 4, replace: '\\input{/etc/passwd}' }] });
          }
          return JSON.stringify({ reply: 'Escaped the percent sign.', fixes: [{ start_line: 4, end_line: 4, replace: '\\item Cut latency 100\\% across distributed microservices.' }] });
        },
      });
      expect(aiRes.compiled).toBe(true);
      expect(aiRes.fixed).toBe(true);
      expect(aiRes.tex).toContain('100\\%');
      expect(aiRes.reply).toBe('Escaped the percent sign.');
    } finally {
      if (prevUrl === undefined) delete process.env.LATEX_URL;
      else process.env.LATEX_URL = prevUrl;
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
