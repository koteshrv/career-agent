/**
 * Offline check: how well does the free estimate (matchScore) agree with AI-style scores?
 *   npx tsx scripts/validate-estimates.ts jobs.json ai-scores.json [profile]
 * jobs.json   array of /v1/jobs rows (needs id, title, description?, seniority?, structured_metadata?).
 *             Fetch it yourself with a session token, a few requests, e.g.
 *             curl -H "authorization: Bearer $TOKEN" 'https://api.careeragent.fyi/v1/jobs?q=java&limit=50' | jq .jobs > jobs.json
 * ai-scores   {"<job id>": 0-100}; from the model's evaluation or a clearly labelled agent rubric pass. Unscored jobs are skipped.
 * profile     backend | frontend | ml (synthetic, no PII). Prints metrics only.
 * No network, no DB, no keys. ponytail: no embedding bonus (similarity=null), so this is the estimate without its <=10-point bonus.
 */
import { readFileSync } from "node:fs";
import { matchScore, jobSkills, jobYears } from "../src/saas/matchscore.ts";

export const PROFILES: Record<string, any> = {
  backend: { skills: ["Java", "Spring Boot", "PostgreSQL", "Kafka", "AWS", "Docker", "Microservices", "REST"], target_roles: ["Backend Engineer", "Java Developer"], total_yoe: 6 },
  frontend: { skills: ["React", "TypeScript", "JavaScript", "CSS", "Next.js", "Redux", "Jest", "HTML"], target_roles: ["Frontend Engineer", "React Developer"], total_yoe: 4 },
  ml: { skills: ["Python", "PyTorch", "SQL", "Pandas", "scikit-learn", "Spark", "MLflow", "AWS"], target_roles: ["Data Scientist", "Machine Learning Engineer"], total_yoe: 5 },
};

const rank = (a: number[]) => { // average ranks for ties
  const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = Array(a.length);
  for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2; i = j + 1; }
  return r;
};
const pearson = (x: number[], y: number[]) => { const n = x.length, mx = x.reduce((a, b) => a + b) / n, my = y.reduce((a, b) => a + b) / n; let s = 0, a = 0, b = 0; for (let i = 0; i < n; i++) { s += (x[i] - mx) * (y[i] - my); a += (x[i] - mx) ** 2; b += (y[i] - my) ** 2; } return s / Math.sqrt(a * b); };
export const spearman = (x: number[], y: number[]) => pearson(rank(x), rank(y));
const topIds = (ids: string[], v: number[], k: number) => new Set(ids.map((id, i) => [id, v[i]] as const).sort((a, b) => b[1] - a[1]).slice(0, k).map((p) => p[0]));
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;

if (process.argv[1]?.endsWith("validate-estimates.ts")) {
  const [jobsFile, aiFile, pname = "backend"] = process.argv.slice(2);
  if (!jobsFile || !aiFile || !PROFILES[pname]) { console.error("usage: validate-estimates.ts jobs.json ai-scores.json [backend|frontend|ml]"); process.exit(1); }
  const jobs: any[] = JSON.parse(readFileSync(jobsFile, "utf8")), ai: Record<string, number> = JSON.parse(readFileSync(aiFile, "utf8"));
  const rows = jobs.filter((j) => typeof ai[j.id] === "number").map((j) => {
    const m = j.structured_metadata, y = jobYears(m);
    const e = matchScore(PROFILES[pname], { title: j.title, description: j.description, skills: jobSkills(m), ...y, seniority: j.seniority }, null).match;
    return { id: j.id as string, e, a: ai[j.id] };
  });
  const n = rows.length; if (n < 20) { console.error(`only ${n} scored jobs; need >= 20`); process.exit(1); }
  const ids = rows.map((r) => r.id), E = rows.map((r) => r.e), A = rows.map((r) => r.a);
  const k10 = Math.min(10, n), k20 = Math.min(20, n), top20pct = Math.ceil(n * 0.2);
  const eTop = topIds(ids, E, top20pct), strong = rows.filter((r) => r.a >= 80);
  console.log(JSON.stringify({
    profile: pname, n, spearman: +spearman(E, A).toFixed(3),
    top10_overlap: overlap(topIds(ids, E, k10), topIds(ids, A, k10)), top20_overlap: overlap(topIds(ids, E, k20), topIds(ids, A, k20)),
    mean_abs_diff: +(rows.reduce((s, r) => s + Math.abs(r.e - r.a), 0) / n).toFixed(1),
    ai_strong: strong.length, strong_in_estimate_top20pct: strong.filter((r) => eTop.has(r.id)).length,
    worst: rows.map((r) => ({ id: r.id, estimate: r.e, ai: r.a })).sort((x, y) => Math.abs(y.estimate - y.ai) - Math.abs(x.estimate - x.ai)).slice(0, 5),
  }, null, 1));
}
