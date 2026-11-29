/**
 * Offline model comparison on the app's real prompts and parsers. NOT part of the runtime.
 *   JOBS=jobs.jsonl OUT=out.json GEMINI_API_KEY=... DATABASE_URL=<throwaway> REDIS_URL=<throwaway> \
 *     tsx scripts/model-eval.ts [N=5] [model,model,...]
 * One call at a time, SLEEP_MS (default 6000) apart; stops at the first HTTP 429. Judge: JUDGE_MODEL (default
 * gemini-3.5-flash), one call per task and sample comparing the models' outputs blind (labels shuffled A/B/C).
 * Synthetic candidate data; the jobs are read from JOBS (jsonl of {title, company, location, description}).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resetGeminiPool } from '../src/saas/gemini-pool';
import {
  autofillPrompt, draftAnswerPrompt, draftPrompt, evaluatePrompt, geminiClient, importPrompt, MAX_OUTPUT,
  parseEvaluations, parseJson, parseMappings, parseProfile, tailorPrompt, type Job,
} from '../src/saas/ai';
import { normalizeResume, outlineOf, resumeText } from '../src/saas/resume';
import { applyPlan } from '../src/saas/tailor';

const N = Number(process.argv[2]) || 5;
const MODELS = (process.argv[3] || 'gemini-3.5-flash-lite,gemma-4-26b-a4b-it,gemma-4-31b-it').split(',');
const JUDGE = process.env.JUDGE_MODEL || 'gemini-3.5-flash';
const SLEEP = Number(process.env.SLEEP_MS) || 6000;
const KEY = (process.env.GEMINI_API_KEY || '').split(',')[0];
const jobs: Job[] = readFileSync(process.env.JOBS!, 'utf8').trim().split('\n').map((l, i) => ({ id: `j${i}`, ...JSON.parse(l) }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- synthetic candidates (no real user data)
const CANDS = [
  { name: 'Asha Rao', title: 'Backend Engineer', city: 'Bengaluru', skills: ['Java', 'Spring Boot', 'Kafka', 'PostgreSQL', 'AWS'] },
  { name: 'Vikram Shah', title: 'Data Engineer', city: 'Pune', skills: ['Python', 'Spark', 'Airflow', 'SQL', 'AWS EMR'] },
  { name: 'Meera Nair', title: 'Full Stack Developer', city: 'Hyderabad', skills: ['React', 'TypeScript', 'Node.js', 'MongoDB', 'Docker'] },
  { name: 'Rahul Verma', title: 'DevOps Engineer', city: 'Chennai', skills: ['Kubernetes', 'Terraform', 'Linux', 'Jenkins', 'Azure'] },
  { name: 'Sneha Iyer', title: 'Software Engineer', city: 'Mumbai', skills: ['C++', 'Python', 'Go', 'gRPC', 'Redis'] },
];
const resumeOf = (c: (typeof CANDS)[number], i: number) => ({
  summary: `${c.title} with ${3 + i} years building production systems in ${c.skills.slice(0, 3).join(', ')}.`,
  skills: c.skills,
  experience: [
    { title: c.title, company: 'Finlytics Pvt Ltd', start: '2022-06', end: '', bullets: [
      `Built a ${c.skills[0]} service handling 1.2M requests/day with p95 under 180 ms.`,
      `Cut infrastructure cost 28% by moving batch jobs to ${c.skills[4]}.`,
      `Mentored 3 junior engineers and led weekly design reviews.`,
      `Added automated tests raising coverage from 41% to 78%.`] },
    { title: 'Associate Engineer', company: 'Zenware Technologies', start: '2020-07', end: '2022-05', bullets: [
      `Migrated a legacy reporting module to ${c.skills[1]}, reducing report time from 40 to 6 minutes.`,
      `Wrote ${c.skills[3]} queries and indexes for a 300 GB dataset.`,
      `Supported production on-call for a payments pipeline.`] },
  ],
  education: [{ degree: 'B.Tech', institution: 'NIT Warangal', field: 'Computer Science', end: '2020' }],
  sections: [{ title: 'Projects', items: [`Open-source ${c.skills[0]} rate-limiter library, 400 GitHub stars.`] }],
});
const profileOf = (c: (typeof CANDS)[number], i: number) => ({
  name: c.name, headline: c.title, location: c.city, skills: c.skills, totalYoe: 3 + i, expected_ctc_lpa: 22 + i * 3,
  experience: resumeOf(c, i).experience.map((e) => ({ title: e.title, company: e.company, startDate: e.start, endDate: e.end, description: e.bullets.join('\n') })),
  education: [{ degree: 'B.Tech', institution: 'NIT Warangal', graduationYear: 2020 }],
});
const resumeTextOf = (c: (typeof CANDS)[number], i: number) => {
  const r = resumeOf(c, i);
  return `${c.name}\n${c.title} | ${c.city} | ${c.name.split(' ')[0].toLowerCase()}@example.com | +91 98765 4321${i}\n\nSUMMARY\n${r.summary}\n\nSKILLS\n${c.skills.join(', ')}\n\nEXPERIENCE\n`
    + r.experience.map((e) => `${e.title}, ${e.company} (${e.start} - ${e.end || 'Present'})\n${e.bullets.map((b) => `- ${b}`).join('\n')}`).join('\n\n')
    + `\n\nEDUCATION\nB.Tech Computer Science, NIT Warangal, 2020\n\nNotice period: 60 days. Current CTC 18 LPA, expected 24 LPA.`;
};

const LABELS: [string, string, string[]?, string?][] = [
  ['First Name', 'text', undefined, 'firstName'], ['Last Name', 'text', undefined, 'lastName'], ['Email Address', 'text', undefined, 'email'],
  ['Mobile number', 'text', undefined, 'phone'], ['Current CTC (LPA)', 'number', undefined, 'currentCtcLpa'],
  ['Expected CTC', 'number', undefined, 'expectedCtcLpa'], ['How soon can you join? (days)', 'number', undefined, 'noticeDays'],
  ['Total years of experience', 'number', undefined, 'totalYoe'], ['LinkedIn profile URL', 'text', undefined, 'linkedin'],
  ['Will you require visa sponsorship?', 'select', ['Yes', 'No'], 'requiresSponsorship'], ['Year of passing', 'number', undefined, 'gradYear'],
  ['Upload your resume', 'file', undefined, 'resume'], ['Why do you want to work at our company?', 'textarea', undefined, 'saved:'],
  ['Highest qualification', 'select', ['B.Tech', 'M.Tech', 'MBA', 'Other'], 'degree'], ['College / University', 'text', undefined, 'institution'],
  ['Current city', 'text', undefined, 'city'], ['Cover letter', 'textarea', undefined, 'coverLetter'], ['Favourite programming meme', 'text', undefined, 'unknown|saved:'],
];

// ---- instrumented fetch: counts statuses, records latency and usage
type Rec = { status: number; ms: number; tokensIn: number; tokensOut: number; thoughts: number; finish?: string };
let last: Rec | null = null;
let halted = false;
const fetchSpy: typeof fetch = async (url, init) => {
  const t0 = Date.now();
  const res = await fetch(url, init);
  const rec: Rec = { status: res.status, ms: Date.now() - t0, tokensIn: 0, tokensOut: 0, thoughts: 0 };
  if (res.ok) {
    const b: any = await res.clone().json().catch(() => ({}));
    rec.tokensIn = b?.usageMetadata?.promptTokenCount ?? 0; rec.tokensOut = b?.usageMetadata?.candidatesTokenCount ?? 0;
    rec.thoughts = b?.usageMetadata?.thoughtsTokenCount ?? 0; rec.finish = b?.candidates?.[0]?.finishReason;
  }
  if (res.status === 429) halted = true;
  last = rec;
  return res;
};
const client = geminiClient(fetchSpy);

interface Row { task: string; model: string; i: number; ok: boolean; err?: string; ms: number; tokensIn: number; tokensOut: number; thoughts: number; finish?: string; status: number; text: string; detail?: any }
const rows: Row[] = [];

async function one(task: string, model: string, i: number, prompt: string, max: number, chain: 'default' | 'answer', check: (text: string) => any) {
  if (halted) return;
  process.env.GEMINI_MODELS = model; process.env.GEMINI_MODELS_ANSWER = model; resetGeminiPool();
  last = null;
  const t0 = Date.now();
  let text = '', ok = false, err: string | undefined, detail: any;
  try {
    text = (await client.generateJson(prompt, max, chain)).text;
    detail = check(text); ok = true;
  } catch (e) { err = (e as Error).message; }
  const r = last as Rec | null;
  rows.push({ task, model, i, ok, err, ms: r?.ms ?? Date.now() - t0, tokensIn: r?.tokensIn ?? 0, tokensOut: r?.tokensOut ?? 0, thoughts: r?.thoughts ?? 0, finish: r?.finish, status: r?.status ?? 0, text, detail });
  console.error(`${task} ${model} #${i} ${ok ? 'ok' : 'FAIL ' + err} ${r?.ms}ms in=${r?.tokensIn} out=${r?.tokensOut} th=${r?.thoughts} ${r?.finish ?? ''}`);
  await sleep(SLEEP);
}

async function main() {
  for (let i = 0; i < N; i++) {
    const c = CANDS[i % CANDS.length];
    const profile = profileOf(c, i);
    const resume = normalizeResume(resumeOf(c, i));
    const outline = outlineOf(resume);
    const job = jobs[i % jobs.length];
    const batch = [0, 1, 2].map((k) => jobs[(i + k) % jobs.length]);
    const expected = new Map<string, string>();
    const picked = LABELS.filter((_, k) => (k + i * 3) % 3 !== 2 || k < 4).slice(0, 10);
    picked.forEach(([l, , , key], idx) => expected.set(String(idx), key!));
    const fields = picked.map(([label, type, options]) => ({ label, type, ...(options ? { options } : {}) }));
    for (const model of MODELS) {
      await one('evaluate', model, i, evaluatePrompt(profile, batch), MAX_OUTPUT.scorePerJob * batch.length + 200, 'default',
        (t) => { const r = parseEvaluations(t, batch.map((j) => j.id)); if (r.length < batch.length) throw new Error(`only ${r.length}/${batch.length} results`); return r.map((x) => ({ id: x.id, score: x.score })); });
      await one('tailor', model, i, tailorPrompt({ job: { title: job.title, company: job.company, description: job.description }, outline }), MAX_OUTPUT.tailor, 'default',
        (t) => { const plan = parseJson(t); if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('no plan');
          const a = applyPlan(outline, plan, { source: `${resumeText(resume)}\n${JSON.stringify(profile)}`, jd: `${job.title}\n${job.description}` }); return { edits: a.edits.length, rejected: a.rejected.length }; });
      await one('draft', model, i, draftPrompt({ kind: 'cover_letter', job, profile } as any), MAX_OUTPUT.draft, 'default',
        (t) => { const x = parseJson(t)?.text; if (typeof x !== 'string' || !x.trim()) throw new Error('empty'); return { words: x.split(/\s+/).length }; });
      await one('import', model, i, importPrompt(resumeTextOf(c, i)), MAX_OUTPUT.resumeImport, 'default',
        (t) => { const p: any = parseProfile(t); return { skills: p.skills?.length, exp: p.experience?.length ?? p.workExperience?.length, keys: Object.keys(p).length }; });
      await one('draft_answer', model, i, draftAnswerPrompt({ question: 'Why are you interested in this role?', job: { title: job.title, company: job.company, excerpt: job.description.slice(0, 1500) }, maxWords: 120, profile, resume: resumeTextOf(c, i) }), MAX_OUTPUT.draftAnswer, 'answer',
        (t) => { const o = parseJson(t); if (!o?.answer) throw new Error('empty answer'); return { words: String(o.answer).split(/\s+/).length, grounded: o.grounded }; });
      await one('autofill', model, i, autofillPrompt(fields), Math.min(MAX_OUTPUT.autofillMax, MAX_OUTPUT.autofillPerField * fields.length + 100), 'answer',
        (t) => { const m = parseMappings(t, fields.length); let hit = 0, tot = 0;
          m.forEach((x, k) => { const e = expected.get(String(k))!; tot++; if (x && e.split('|').some((q) => (q.endsWith(':') ? x.key.startsWith(q) : x.key === q))) hit++; });
          if (m.some((x) => !x)) throw new Error('missing mappings'); return { acc: hit / tot }; });
    }
  }
  // ---- judge (blind), 2 samples per task
  const judged: any[] = [];
  for (const task of ['evaluate', 'tailor', 'draft', 'import', 'draft_answer', 'autofill']) {
    for (const i of [0, 1]) {
      if (halted) break;
      const group = MODELS.map((m) => rows.find((r) => r.task === task && r.model === m && r.i === i)).filter((r): r is Row => !!r && r.ok);
      if (group.length < 2) continue;
      const order = group.map((_, k) => k).sort(() => Math.random() - 0.5);
      const labels = order.map((k, n) => ({ label: 'ABC'[n], row: group[k] }));
      const prompt = `You are a strict judge comparing ${labels.length} model outputs for the same task: "${task}" in a job-search assistant.
Rubric (1-5 each): correctness/grounding (no invented facts, follows the prompt's rules), usefulness, format adherence. Penalise hallucinated facts hardest.
TASK PROMPT:
${promptFor(task, i).slice(0, 6000)}
${labels.map((l) => `OUTPUT ${l.label}:\n${l.row.text.slice(0, 3500)}`).join('\n\n')}
Return JSON only: {"scores":{${labels.map((l) => `"${l.label}":{"correctness":0,"usefulness":0,"format":0}`).join(',')}},"note":"one sentence"}`;
      const res = await fetchSpy(`https://generativelanguage.googleapis.com/v1beta/models/${JUDGE}:generateContent`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 1500 } }),
      });
      if (res.ok) {
        try {
          const b: any = await res.json();
          const out = JSON.parse(b.candidates[0].content.parts.filter((p: any) => !p.thought).map((p: any) => p.text).join(''));
          for (const l of labels) judged.push({ task, i, model: l.row.model, ...out.scores?.[l.label], note: out.note });
        } catch (e) { console.error('judge parse fail', task, i); }
      } else console.error('judge status', res.status);
      await sleep(SLEEP);
    }
  }
  writeFileSync(process.env.OUT || 'model-eval.json', JSON.stringify({ models: MODELS, judge: JUDGE, rows, judged, halted }, null, 1));
  summarize(judged);

  function promptFor(task: string, i: number) {
    const c = CANDS[i % CANDS.length]; const job = jobs[i % jobs.length]; const batch = [0, 1, 2].map((k) => jobs[(i + k) % jobs.length]);
    const profile = profileOf(c, i); const resume = normalizeResume(resumeOf(c, i));
    switch (task) {
      case 'evaluate': return evaluatePrompt(profile, batch);
      case 'tailor': return tailorPrompt({ job: { title: job.title, company: job.company, description: job.description }, outline: outlineOf(resume) });
      case 'draft': return draftPrompt({ kind: 'cover_letter', job, profile } as any);
      case 'import': return importPrompt(resumeTextOf(c, i));
      case 'draft_answer': return draftAnswerPrompt({ question: 'Why are you interested in this role?', job: { title: job.title, company: job.company, excerpt: job.description.slice(0, 1500) }, maxWords: 120, profile, resume: resumeTextOf(c, i) });
      default: return 'Map form fields to profile keys (see keys list in the output).';
    }
  }
}

function pct(a: number[], p: number) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; }
function summarize(judged: any[]) {
  for (const task of ['evaluate', 'tailor', 'draft', 'import', 'draft_answer', 'autofill']) for (const m of MODELS) {
    const r = rows.filter((x) => x.task === task && x.model === m); if (!r.length) continue;
    const ms = r.map((x) => x.ms); const avg = (f: (x: Row) => number) => Math.round(r.reduce((s, x) => s + f(x), 0) / r.length);
    const j = judged.filter((x) => x.task === task && x.model === m);
    const jm = j.length ? (j.reduce((s, x) => s + (x.correctness + x.usefulness + x.format) / 3, 0) / j.length).toFixed(2) : '-';
    const trunc = r.filter((x) => x.finish && x.finish !== 'STOP').length;
    console.log(`${task.padEnd(13)} ${m.padEnd(24)} parse ${r.filter((x) => x.ok).length}/${r.length} p50 ${pct(ms, 0.5)}ms p95 ${pct(ms, 0.95)}ms in ${avg((x) => x.tokensIn)} out ${avg((x) => x.tokensOut)} think ${avg((x) => x.thoughts)} nonSTOP ${trunc} judge ${jm}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
