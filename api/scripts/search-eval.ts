/**
 * Search eval: a fixed golden set run through GET /v1/jobs (app.inject), graded by pattern, not by a human.
 *
 *   NODE_API_KEY=evalkey DATABASE_URL=postgres://...@127.0.0.1:PORT/db REDIS_URL=redis://127.0.0.1:PORT \
 *     npx tsx scripts/search-eval.ts [--app=<path to an app.ts, default ../src/app>] [--json=out.json] [--verbose]
 *
 * Run it on a throwaway database only (it refuses a non-loopback DATABASE_URL). The same file runs the old code for a
 * baseline: point --app at src/app.ts of a checkout of the commit to compare (that checkout needs its node_modules).
 *
 * Grading. A result's gain is the share of the query's words found in its title + location + tech stack (each word is a
 * regex, with an alias list: apim ~ "api management"); the ideal list holds min(10, minRelevant) jobs of gain 1, so a
 * query that returns nothing scores 0 and one with only partial matches scores below one with full matches. nDCG@10 is
 * the mean. Word matching is prefix-loose (manager ~ management). A body-only match counts as a miss here, so absolute numbers are a floor; compare runs, not to 1.0.
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

type Q = {
  q: string;            // the q= value
  extra?: string;       // more query string (filters)
  words?: string[];     // regex sources to grade by; default: derived from q
  min?: number;         // min results expected (default 10); 0 = may be empty (gibberish)
  not?: string;         // regex a top-10 title must not match
  ms?: number;          // latency budget for one page (default 300)
};

const ALIAS: Record<string, string> = {
  apim: 'apim|api management', k8s: 'k8s|kubernetes', js: '\\bjs\\b|javascript', ml: '\\bml\\b|machine learning',
  gcp: 'gcp|google cloud', dotnet: '\\.net|dotnet|c#', genai: 'gen ?ai|generative', sde: 'sde|software (development )?engineer',
  sre: 'sre|site reliability', 'node.js': 'node', nodejs: 'node', developer: 'developer|engineer|programmer|sde|swe',
  engineer: 'engineer|developer|sde|swe', bangalore: 'bangalore|bengaluru', actions: 'actions', ux: 'ux|user experience',
  ui: '\\bui\\b|user interface', mlops: 'mlops|ml ops|machine learning', cybersecurity: 'security|cyber', fintech: 'fintech|finance|payments|banking',
  react: 'react', golang: 'golang|\\bgo\\b', java: '\\bjava\\b', sap: '\\bsap\\b', aws: '\\baws\\b|amazon web', 'ci/cd': 'ci/?cd',
};
const STOP = new Set(['a', 'an', 'and', 'for', 'in', 'with', 'of', 'the', 'senior', 'junior']);
const wordsOf = (q: string) => q.toLowerCase().split(/[\s,]+/).filter((w) => w && !STOP.has(w))
  .map((w) => ALIAS[w] ?? `\\b${(w.length >= 7 ? w.slice(0, -2) : w).replace(/[.+#]/g, (c) => `\\${c}`)}`);

const T = (q: string, o: Partial<Q> = {}): Q => ({ q, ...o });
// 30 titles, 25 skills, 30 combinations, 10 aliases, 13 many-word / legacy / filter / nothing-matches.
export const GOLDEN: Q[] = [
  ...['software engineer', 'data scientist', 'product manager', 'devops engineer', 'frontend developer', 'backend developer', 'full stack developer',
    'data analyst', 'machine learning engineer', 'qa engineer', 'business analyst', 'project manager', 'site reliability engineer', 'cloud architect',
    'security engineer', 'android developer', 'ios developer', 'ux designer', 'technical writer', 'sales manager', 'hr manager', 'accountant',
    'java developer', 'python developer', 'golang developer', 'data engineer', 'solutions architect', 'scrum master', 'mobile developer', 'network engineer',
  ].map((q) => T(q)),
  ...['azure apim', 'kubernetes', 'terraform', 'react', 'angular', 'node.js', 'spring boot', 'aws lambda', 'snowflake', 'kafka', 'power bi', 'tableau',
    'salesforce', 'sap', 'selenium', 'docker', 'django', 'flutter', 'pytorch', 'golang', 'rust', 'scala', 'mongodb', 'postgresql', 'graphql',
  ].map((q) => T(q)),
  ...['azure apim python github actions', 'react developer pune', 'java spring boot microservices', 'python django developer bangalore',
    'aws devops engineer hyderabad', 'senior data engineer snowflake', 'machine learning engineer pytorch', 'sap abap consultant',
    'full stack developer react node', 'devops kubernetes terraform', 'azure data engineer databricks', 'frontend developer angular typescript',
    'java developer mumbai', 'qa automation selenium', 'product manager fintech', 'data scientist nlp', 'ios developer swift', 'android kotlin developer',
    'salesforce developer apex', 'cloud engineer azure', 'site reliability engineer kubernetes', 'c# developer azure', 'backend engineer golang kafka',
    'mlops engineer', 'business analyst sql power bi', 'cybersecurity analyst', 'embedded c developer', 'ui ux designer figma',
    'technical program manager', 'junior python developer chennai',
  ].map((q) => T(q, { min: 5 })),
  ...['k8s engineer', 'js developer', 'ml engineer', 'gcp data engineer', 'sde 2', 'sre', 'dotnet developer', 'nodejs backend', 'genai engineer', 'apim developer',
  ].map((q) => T(q)),
  T('azure apim python github actions terraform docker kubernetes', { min: 10 }),      // too many words for one job: partial must fill the page
  ...['python aws azure gcp developer pune', 'senior java angular kafka kubernetes architect', 'react node python mongodb aws developer',
    'salesforce sap java developer', 'data scientist tableau power bi nlp', 'devops terraform ansible jenkins kubernetes docker azure',
    'golang rust scala developer', 'ios android flutter react native developer',
  ].map((q) => T(q, { min: 10 })),                                                        // many words: no job has them all, partial must fill the page
  T('react, angular', { min: 10 }),                                                       // legacy comma = alternatives
  T('developer', { extra: 'must_skills=python,django', min: 3, words: ['developer|engineer', 'python', 'django'] }), // the one hard skill filter
  T('zzzqqxx', { min: 0 }), T('qwxzv plorb', { min: 0 }),                                 // nothing matches: must be empty, not noisy
];

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : 0; };
const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);

async function main() {
  const dbUrl = process.env.DATABASE_URL ?? '';
  if (!/@(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(dbUrl) && !process.argv.includes('--allow-remote')) {
    console.error('Refusing to run: DATABASE_URL is not a loopback address (use a throwaway database).');
    process.exit(2);
  }
  const appPath = path.resolve(arg('app') ?? path.join(__dirname, '../src/app.ts'));
  const app = (await import(pathToFileURL(appPath).href)).default;
  await app.ready();
  const get = async (qs: string) => {
    const t = process.hrtime.bigint();
    const r = await app.inject({ method: 'GET', url: `/v1/jobs?${qs}`, headers: { 'x-api-key': process.env.NODE_API_KEY ?? '' } });
    return { ms: Number(process.hrtime.bigint() - t) / 1e6, status: r.statusCode, body: r.json() as any };
  };
  const qsOf = (g: Q, limit: number) => `q=${encodeURIComponent(g.q)}&anywhere=1&limit=${limit}${g.extra ? `&${g.extra}` : ''}`;

  // Pass 1 warms the database (limit 19, its own cache keys); pass 2 is measured (limit 20 = a cold app-level cache).
  const first: number[] = [];
  for (const g of GOLDEN) first.push((await get(qsOf(g, 19))).ms);

  const rows = [];
  for (const [i, g] of GOLDEN.entries()) {
    const { ms, status, body } = await get(qsOf(g, 20));
    const jobs: any[] = body.jobs ?? [];
    const words = (g.words ?? wordsOf(g.q)).map((w) => new RegExp(w, 'i'));
    const text = (j: any) => `${j.title} ${j.location ?? ''} ${[j.structured_metadata?.tech_stack, j.structured_metadata?.required_skills].flat().filter(Boolean).join(' ')}`;
    const min = g.min ?? 10;
    const ideal = Math.min(10, Math.max(min, 1)); // a query with fewer true matches than 10 is judged on that many places
    const gains = jobs.slice(0, ideal).map((j) => words.filter((w) => w.test(text(j))).length / words.length);
    const dcg = (xs: number[]) => xs.reduce((s, x, k) => s + (2 ** x - 1) / Math.log2(k + 2), 0);
    const ndcg = min === 0 ? (jobs.length === 0 ? 1 : 0) : dcg(gains) / dcg(Array(ideal).fill(1));
    const bad = g.not ? jobs.slice(0, 10).filter((j) => new RegExp(g.not!, 'i').test(j.title)).length : 0;
    // The count and the list share a WHERE: a complete, uncapped, all-words list has exactly `total` rows (one per group).
    const agree = !(body.search?.mode === 'all' && !body.has_more && !body.total_capped && body.total !== undefined) || body.total === jobs.length;
    rows.push({
      q: g.q + (g.extra ? ` [${g.extra}]` : ''), status, ms, first: first[i], n: jobs.length, total: body.total ?? null, mode: body.search?.mode ?? null,
      partialFlag: Boolean(body.search?.partial), ndcg, bad, minOk: jobs.length >= min, budgetOk: ms <= (g.ms ?? 300), agree, min,
      top: jobs.slice(0, 3).map((j) => j.title),
    });
  }

  const wanted = rows.filter((r) => r.min > 0);
  const out = {
    queries: rows.length,
    ndcg10: rows.reduce((s, r) => s + r.ndcg, 0) / rows.length,
    zeroResultRate: wanted.filter((r) => r.n === 0).length / wanted.length,
    minCountMet: rows.filter((r) => r.minOk).length / rows.length,
    mustNotViolations: rows.reduce((s, r) => s + r.bad, 0),
    countListDisagree: rows.filter((r) => !r.agree).length,
    partialTimeouts: rows.filter((r) => r.partialFlag).length,
    errors: rows.filter((r) => r.status !== 200).length,
    p50ms: pct(rows.map((r) => r.ms), 0.5), p95ms: pct(rows.map((r) => r.ms), 0.95), maxMs: Math.max(...rows.map((r) => r.ms)),
    firstRunP95ms: pct(first, 0.95), overBudget: rows.filter((r) => !r.budgetOk).length,
  };
  if (process.argv.includes('--verbose')) for (const r of rows) console.log(`${r.ndcg.toFixed(2)} ${String(Math.round(r.ms)).padStart(5)}ms n=${String(r.n).padStart(2)} total=${r.total} ${r.mode ?? '-'}  ${r.q}  -> ${r.top.join(' | ')}`);
  console.log(JSON.stringify(out, null, 2));
  const j = arg('json');
  if (j) fs.writeFileSync(j, JSON.stringify({ out, rows }, null, 2));

  // Thresholds: what "good" means on the throwaway sample (the latency one is the spec's warm page-1 p95).
  const fails: string[] = [];
  if (out.ndcg10 < 0.7) fails.push(`nDCG@10 ${out.ndcg10.toFixed(3)} < 0.70`);
  if (out.zeroResultRate > 0.02) fails.push(`zero-result rate ${(out.zeroResultRate * 100).toFixed(1)}% > 2%`);
  if (out.p95ms > 300) fails.push(`p95 ${out.p95ms.toFixed(0)}ms > 300ms`);
  if (out.mustNotViolations) fails.push(`${out.mustNotViolations} must-not-appear hits`);
  if (out.countListDisagree) fails.push(`${out.countListDisagree} count/list disagreements`);
  if (out.errors) fails.push(`${out.errors} non-200 responses`);
  if (out.minCountMet < 0.95) fails.push(`min-count met ${(out.minCountMet * 100).toFixed(0)}% < 95%`);
  if (fails.length) { console.error(`FAIL\n- ${fails.join('\n- ')}`); process.exit(1); }
  console.log('PASS');
  process.exit(0);
}
if (require.main === module || process.argv[1]?.endsWith('search-eval.ts')) main().catch((e) => { console.error(e); process.exit(2); });
