/**
 * Offline: how do the default feed (stage 1), free Rank all (skill_overlap) and Pro Rank all (exact) order jobs, against AI scores?
 *   npx tsx scripts/validate-rank-all.ts emit  <dir>   write the read-only SQL (feed-<p>.sql, free-<p>.sql) to run on a replica
 *   npx tsx scripts/validate-rank-all.ts run   <dir>   score + report; <dir> holds the query results (see the usage notes in this file)
 * No DB or network access from this script. The scoring functions are the real ones (matchscore.ts, diversify.ts); the worker's
 * scoreRow/compareCandidates and the stage 1 / worker pool SQL are copied here because importing matching.ts opens Redis/PG.
 * ponytail: copies drift from rank-store.ts (finalScore) / matching.ts; if those change, re-sync (a test would need the DB).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { matchScore, jobSkills, jobYears, skillParts, skillSpellings, SIM_NEUTRAL } from "../src/saas/matchscore.ts";
import { diversify } from "../src/saas/diversify.ts";
import { PROFILES, spearman } from "./validate-estimates.ts";

const MIN_SCORE = Number(process.env.MIN_SCORE ?? 70), PER_COMPANY = 5, SNAP_DEPTH = 3000, N_ACTIVE = 965189;
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const arr = (a: string[]) => `ARRAY[${a.map(q).join(",")}]::text[]`;
const keywordQuery = (terms: string[]) => [...new Set(terms.map((t) => t.replace(/["'()|&!<>:*\\-]/g, " ").replace(/\bor\b/gi, " ").replace(/\s+/g, " ").trim()).filter(Boolean))].join(" or ");
const where = (y: number) => `j.status='active' AND j.is_flagged=false AND j.hidden_reason IS NULL AND (j.yoe_min IS NULL OR j.yoe_min <= ${y}+2) AND (j.yoe_max IS NULL OR j.yoe_max >= ${y}-2)`;
const META_KEYS = ["tech_stack", "required_skills", "rules", "yoe_min", "yoe_max", "salary_min", "salary_max", "currency", "salary_period"];
const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));

function emit(dir: string) {
  for (const [name, p] of Object.entries(PROFILES)) {
    const parts = skillParts(p.skills).slice(0, 30), sk = arr(skillSpellings(parts)), tq = q(keywordQuery([...p.target_roles, ...parts])), W = where(p.total_yoe);
    const title = `to_tsvector('english', coalesce(j.title,'')) @@ websearch_to_tsquery('english', ${tq})`;
    const head = `SET default_transaction_read_only=on; SET statement_timeout='90s';\n`;
    // Stage 1 pools (limit 200 -> fetch 800 per pool; ranks let us read the limit-50 slice, the first 200 of each).
    writeFileSync(`${dir}/feed-${name}.sql`, head + `WITH p1 AS (SELECT id, row_number() OVER (ORDER BY ov DESC, created_at DESC) rk FROM (SELECT j.id, j.created_at, (SELECT count(*) FROM unnest(j.skills) x WHERE x = ANY(${sk})) ov FROM jobs j WHERE ${W} AND j.skills && ${sk}) c ORDER BY rk LIMIT 800),
p2 AS (SELECT id, row_number() OVER (ORDER BY created_at DESC) rk FROM (SELECT j.id, j.created_at FROM jobs j WHERE ${W} AND ${title} ORDER BY j.created_at DESC LIMIT 800) c)
SELECT json_agg(t) FROM (SELECT j.id, j.company, j.title, COALESCE(j.group_id, j.id::text) gk, jsonb_build_object(${META_KEYS.map((k) => `'${k}', j.structured_metadata->'${k}'`).join(", ")}) meta, j.seniority, j.yoe_min c1, j.yoe_max c2, j.skills,
 CASE WHEN cardinality(j.skills) > 0 THEN '' ELSE left(coalesce(j.cleaned_description, j.raw_description, ''), 4000) END description, COALESCE(j.posted_at, j.created_at) posted_at, p1.rk r1, p2.rk r2
 FROM jobs j LEFT JOIN p1 ON p1.id=j.id LEFT JOIN p2 ON p2.id=j.id WHERE p1.id IS NOT NULL OR p2.id IS NOT NULL) t;\n`);
    // The free worker's pools: the 3000 newest per pool.
    writeFileSync(`${dir}/free-${name}.sql`, head + `WITH p1 AS (SELECT j.id, row_number() OVER (ORDER BY j.created_at DESC) rk FROM jobs j WHERE ${W} AND j.skills && ${sk} ORDER BY j.created_at DESC LIMIT ${SNAP_DEPTH}),
p2 AS (SELECT j.id, row_number() OVER (ORDER BY j.created_at DESC) rk FROM jobs j WHERE ${W} AND ${title} ORDER BY j.created_at DESC LIMIT ${SNAP_DEPTH})
SELECT json_agg(t) FROM (SELECT j.id, j.company, j.title, COALESCE(j.group_id, j.id::text) gk, j.skills, j.yoe_min, j.yoe_max, j.seniority, COALESCE(j.posted_at, j.created_at) posted_at, p1.rk r1, p2.rk r2
 FROM jobs j LEFT JOIN p1 ON p1.id=j.id LEFT JOIN p2 ON p2.id=j.id WHERE p1.id IS NOT NULL OR p2.id IS NOT NULL) t;\n`);
  }
}

/**
 * Embedding proxy (no model key offline): the profile vector is replaced by the centroid of <=40 sample jobs whose title holds a target role
 * (no AI scores used), run read-only on the replica. Doc-to-doc cosine runs higher than a real query-to-doc one, so `run` shifts the
 * sims so their sample median equals SIM_NEUTRAL's 0.576 (the measured real median). A sensitivity, not the real profile embedding.
 */
function proxySql(dir: string) {
  const judged = Object.keys(read(`/tmp/claude-1000/val/backend.ai-scores.json`)).concat(Object.keys(read(`/tmp/claude-1000/val/frontend.ai-scores.json`)), Object.keys(read(`/tmp/claude-1000/val/ml.ai-scores.json`)));
  const jset = new Set(judged), sample: Row[] = read(`${dir}/sample.json`);
  for (const [name, p] of Object.entries(PROFILES)) {
    const y = p.total_yoe, vis = (r: Row) => (r.yoe_min == null || r.yoe_min <= y + 2) && (r.yoe_max == null || r.yoe_max >= y - 2);
    const src = sample.filter((r) => !jset.has(r.id) && p.target_roles.some((t: string) => r.title.toLowerCase().includes(t.toLowerCase()))).slice(0, 40).map((r) => r.id);
    const gate = sample.filter(vis).filter((r) => scoreRow(p, r, null, false)).map((r) => r.id);
    const feedIds = read(`${dir}/feed-${name}.json`).map((r: any) => r.id);
    const calib = sample.filter(vis).slice(0, 3000).map((r) => r.id);
    const ids = (a: string[]) => `ARRAY[${[...new Set(a)].map(q).join(",")}]::uuid[]`;
    const parts = skillParts(p.skills).slice(0, 30), W = where(y);
    const sims = (a: string[]) => `(SELECT json_object_agg(e.job_id, round((1-(e.embedding <=> c.v))::numeric,4)) FROM job_embeddings e, c WHERE e.job_id = ANY(${ids(a)}))`;
    const C = `WITH c AS (SELECT avg(embedding) v FROM job_embeddings WHERE job_id = ANY(${ids(src)}))`;
    // a: similarities of judged / gate-passing sample / feed rows / calibration rows; b: the 1000 nearest (vector retrieval). Run separately.
    writeFileSync(`${dir}/proxy-${name}.a.sql`, `SET default_transaction_read_only=on; SET statement_timeout='120s';\n${C}
SELECT json_build_object('centroid_n', ${src.length}, 'judged', ${sims(judged)}, 'sample', ${sims([...gate, ...feedIds])},
 'calib', (SELECT json_agg(round((1-(e.embedding <=> c.v))::numeric,4)) FROM job_embeddings e, c WHERE e.job_id = ANY(${ids(calib)})));\n`);
    writeFileSync(`${dir}/proxy-${name}.b.sql`, `SET default_transaction_read_only=on; SET statement_timeout='120s';\nBEGIN; SET LOCAL hnsw.iterative_scan=relaxed_order; SET LOCAL hnsw.ef_search=1000;
${C}
SELECT json_agg(t) FROM (SELECT j.id, j.company, j.title, COALESCE(j.group_id, j.id::text) gk, jsonb_build_object(${META_KEYS.map((k) => `'${k}', j.structured_metadata->'${k}'`).join(", ")}) meta, j.seniority, j.yoe_min c1, j.yoe_max c2, j.skills,
   CASE WHEN cardinality(j.skills) > 0 THEN '' ELSE left(coalesce(j.cleaned_description, j.raw_description, ''), 4000) END description, COALESCE(j.posted_at, j.created_at) posted_at, 1-(e.embedding <=> c.v) sim
   FROM jobs j JOIN job_embeddings e ON e.job_id=j.id, c WHERE ${W} ORDER BY e.embedding <=> c.v LIMIT 1000) t;
COMMIT;\n`);
  }
}

type Row = { id: string; company: string; title: string; gk: string; skills: string[] | null; yoe_min: number | null; yoe_max: number | null; seniority: string | null; posted_at: string };
type Cand = { id: string; gk: string; company: string; title: string; similarity: number | null; match: number; shown: number; at: number };
// copy of compareCandidates (matching.ts): no AI scores here, so shown === match
const cmp = (a: Cand, b: Cand) => b.shown - a.shown || b.match - a.match || (b.similarity ?? 0) - (a.similarity ?? 0) || b.at - a.at || a.id.localeCompare(b.id);
const colScore = (p: any, r: Row, sim: number | null) => matchScore(p, { title: r.title, skills: r.skills ?? [], yoe_min: r.yoe_min, yoe_max: r.yoe_max, seniority: r.seniority }, sim).match; // worker: columns, no description
// copy of the old scoreRow (now finalScore + readGate in rank-store.ts); hasVec = the user has a profile embedding
function scoreRow(p: any, r: Row, rawSim: number | null, hasVec: boolean): Cand | null {
  const sim = rawSim ?? (hasVec ? SIM_NEUTRAL : null);
  const m = colScore(p, r, sim), gate = sim == null ? m : colScore(p, r, null);
  if (!((m > 0 || (sim != null && sim > 0)) && gate >= MIN_SCORE)) return null;
  return { id: r.id, gk: r.gk, company: r.company, title: r.title, similarity: sim, match: m, shown: m, at: Date.parse(r.posted_at) || 0 };
}
/** the worker's tail: best per group, sort, diversify to depth */
function snapshot(cands: Cand[], depth = SNAP_DEPTH): Cand[] {
  const best = new Map<string, Cand>();
  for (const c of cands) { const e = best.get(c.gk); if (!e || cmp(c, e) < 0) best.set(c.gk, c); }
  return diversify([...best.values()].sort(cmp), depth, PER_COMPANY);
}

const metrics = (ids: string[], est: number[], ai: number[], at: number[]) => {
  const order = (v: number[]) => ids.map((_, i) => i).sort((a, b) => v[b] - v[a] || at[b] - at[a]).map((i) => ids[i]);
  const eo = order(est), ao = order(ai), top = (o: string[], k: number) => new Set(o.slice(0, k)), ov = (k: number) => [...top(eo, k)].filter((x) => top(ao, k).has(x)).length;
  const strong = ids.filter((_, i) => ai[i] >= 80), t20 = top(eo, Math.ceil(ids.length * 0.2)), gated = ids.filter((_, i) => est[i] >= MIN_SCORE);
  return {
    spearman: +spearman(est, ai).toFixed(2), top10: ov(10), top20: ov(20), mad: +(est.reduce((s, e, i) => s + Math.abs(e - ai[i]), 0) / ids.length).toFixed(1),
    strong: strong.length, strong_top20pct: strong.filter((x) => t20.has(x)).length, strong_past_gate: strong.filter((x) => gated.includes(x)).length,
  };
};

function run(dir: string) {
  const judged = new Map<string, Row & { has_emb: number | null }>(read(`${dir}/judged.cols.json`).map((r: any) => [r.id, r]));
  const sample: Row[] = [...new Map<string, Row>(read(`${dir}/sample.json`).map((r: any) => [r.id, r])).values()];
  const scale = N_ACTIVE / sample.length;
  const out: any[] = [];
  const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
  for (const [name, p] of Object.entries(PROFILES)) {
    const jobs: any[] = read(`/tmp/claude-1000/val/${name}.jobs.json`), ai: Record<string, number> = read(`/tmp/claude-1000/val/${name}.ai-scores.json`);
    const ids = jobs.map((j) => j.id), A = ids.map((i) => ai[i]), at = ids.map((i) => Date.parse(judged.get(i)!.posted_at) || 0);
    const strong = ids.filter((i) => ai[i] >= 80);
    // 1. plain estimate (metadata skills + description), the feed's scoring (description only when the skills column is empty), the worker's (columns only)
    const plain = jobs.map((j) => matchScore(p, { title: j.title, description: j.description, skills: jobSkills(j.structured_metadata), ...jobYears(j.structured_metadata), seniority: j.seniority }, null).match);
    const feed = jobs.map((j) => { const c = judged.get(j.id)!; return matchScore(p, { title: j.title, description: c.skills?.length ? "" : j.description, skills: jobSkills(j.structured_metadata), ...(c.yoe_min != null || c.yoe_max != null ? { yoe_min: c.yoe_min, yoe_max: c.yoe_max } : jobYears(j.structured_metadata)), seniority: c.seniority }, null).match; });
    const worker = ids.map((i) => colScore(p, judged.get(i)!, null));
    const res: any = { profile: name, n: ids.length, ai_strong: strong.length, plain: metrics(ids, plain, A, at), feed: metrics(ids, feed, A, at), worker: metrics(ids, worker, A, at) };
    const proxy = (() => {
      try {
        const r = { ...read(`${dir}/proxy-${name}.a.json`), pool: read(`${dir}/proxy-${name}.b.json`) }, shift = median(r.calib) - SIM_NEUTRAL, adj = (m: Record<string, number>) => Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, v - shift]));
        return { shift, judged: adj(r.judged) as Record<string, number | null>, sample: adj(r.sample) as Record<string, number | null>, pool: (r.pool ?? []).map((x: any) => ({ ...x, sim: x.sim - shift })) as any[] };
      } catch { return null; }
    })();
    if (proxy) res.worker_proxy_vec = metrics(ids, ids.map((i, k) => Math.min(100, worker[k] + bonus(proxy.judged[i] ?? SIM_NEUTRAL))), A, at);
    // 2. free Rank all: the real pools (3000 newest per pool) scored with the worker's rule
    const fr: any[] = read(`${dir}/free-${name}.json`);
    const freeSnap = snapshot(fr.map((r) => scoreRow(p, r, null, false)).filter(Boolean) as Cand[]);
    const freePos = new Map(freeSnap.map((c, i) => [c.id, i + 1]));
    res.free = { pool_rows: fr.length, strong_in_pool: strong.filter((i) => fr.some((r) => r.id === i)).length, listed: freeSnap.length, ...recall(strong, freePos), judged_in_pool: ids.filter((i) => fr.some((r) => r.id === i)).length };
    // 3. default feed: stage 1 pools, scored the feed's way, cut at min_score, diversified
    const fd: any[] = read(`${dir}/feed-${name}.json`);
    const feedRow = (r: any) => ({ ...r, yoe: undefined });
    const scoreFeed = (r: any, sim: number | null) => matchScore(p, { title: r.title, description: r.description, skills: jobSkills(r.meta), ...(r.c1 != null || r.c2 != null ? { yoe_min: r.c1, yoe_max: r.c2 } : jobYears(r.meta)), seniority: r.seniority }, sim).match;
    const page = (rows: any[], limit: number) => {
      const best = new Map<string, Cand>();
      const cs = rows.map((r): Cand => ({ id: r.id, gk: r.gk, company: r.company, title: r.title, similarity: null, match: scoreFeed(r, null), shown: 0, at: Date.parse(r.posted_at) || 0 })).map((c) => ({ ...c, shown: c.match }));
      for (const c of cs.sort(cmp)) if (!best.has(c.gk)) best.set(c.gk, c);
      return diversify([...best.values()].filter((c) => c.shown >= MIN_SCORE), limit + 1, PER_COMPANY).slice(0, limit);
    };
    const slice50 = fd.filter((r) => (r.r1 && r.r1 <= 200) || (r.r2 && r.r2 <= 200)), slice200 = fd;
    const p50 = new Map(page(slice50, 50).map((c, i) => [c.id, i + 1])), p200 = new Map(page(slice200, 200).map((c, i) => [c.id, i + 1]));
    const inSet = (rows: any[]) => strong.filter((i) => rows.some((r) => r.id === i)).length;
    res.feed = { ...res.feed, slice_rows_limit50: slice50.length, strong_in_slice_limit50: inSet(slice50), strong_in_page_50: strong.filter((i) => p50.has(i)).length, slice_rows_limit200: slice200.length, strong_in_slice_limit200: inSet(slice200), strong_in_page_200: strong.filter((i) => p200.has(i)).length };
    if (proxy) {
      // hybrid feed (what a user with a profile embedding gets): keyword pools + the 1000 nearest by (proxy) vector, scored with the similarity bonus
      const simOf = new Map<string, number>(); for (const r of proxy.pool) simOf.set(r.id, r.sim);
      for (const r of fd) if (!simOf.has(r.id) && proxy.sample[r.id] != null) simOf.set(r.id, proxy.sample[r.id]!);
      const hyb = (kw: any[], limit: number) => {
        const m = new Map<string, any>(); for (const r of [...proxy.pool, ...kw]) if (!m.has(r.id)) m.set(r.id, r);
        const rows = [...m.values()], best = new Map<string, Cand>();
        const cs = rows.map((r): Cand => { const sim = simOf.get(r.id) ?? null, mt = scoreFeed(r, sim); return { id: r.id, gk: r.gk, company: r.company, title: r.title, similarity: sim, match: mt, shown: mt, at: Date.parse(r.posted_at) || 0 }; });
        for (const c of cs.sort(cmp)) if (!best.has(c.gk)) best.set(c.gk, c);
        return { rows, page: diversify([...best.values()].filter((c) => c.shown >= MIN_SCORE), limit + 1, PER_COMPANY).slice(0, limit) };
      };
      const h50 = hyb(slice50, 50), h200 = hyb(slice200, 200), has = (rows: any[]) => strong.filter((i) => rows.some((r) => r.id === i)).length;
      res.feed_hybrid_proxy = { slice_rows_limit50: h50.rows.length, strong_in_slice_limit50: has(h50.rows), strong_in_page_50: strong.filter((i) => h50.page.some((c) => c.id === i)).length, slice_rows_limit200: h200.rows.length, strong_in_slice_limit200: has(h200.rows), strong_in_page_200: strong.filter((i) => h200.page.some((c) => c.id === i)).length };
    }
    // 4. Pro exact (no profile embedding): whole filtered corpus; rank estimated from the uniform sample, scaled
    const y = p.total_yoe, vis = (r: Row) => (r.yoe_min == null || r.yoe_min <= y + 2) && (r.yoe_max == null || r.yoe_max >= y - 2);
    const sc = sample.filter(vis).map((r) => scoreRow(p, r, null, false)).filter(Boolean) as Cand[];
    const est = estRanks(sc, ids, (i) => scoreRow(p, judged.get(i)!, null, false), scale);
    res.pro_exact = { sample_rows_passing_gate: sc.length, est_corpus_listed: Math.round(sc.length * scale), ...recall(strong, est) };
    if (proxy) {
      const sc2 = sample.filter(vis).map((r) => scoreRow(p, r, proxy.sample[r.id] ?? null, true)).filter(Boolean) as Cand[];
      const est2 = estRanks(sc2, ids, (i) => scoreRow(p, judged.get(i)!, proxy.judged[i] ?? null, true), scale);
      res.pro_exact_proxy_vec = { vec_shift: +proxy.shift.toFixed(3), est_corpus_listed: Math.round(sc2.length * scale), ...recall(strong, est2) };
    }
    out.push(res);
  }
  console.log(JSON.stringify(out, null, 1));
}
/** est. corpus rank of each judged job: 1 + (sample rows ordered before it) x scale; binary search over the sorted sample */
function estRanks(sc: Cand[], ids: string[], score: (id: string) => Cand | null, scale: number) {
  const sorted = [...sc].sort(cmp), out = new Map<string, number>();
  for (const i of ids) {
    const j = score(i); if (!j) continue;
    let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (cmp(sorted[m], j) < 0) lo = m + 1; else hi = m; }
    out.set(i, 1 + lo * scale);
  }
  return out;
}
const bonus = (sim: number) => Math.min(Math.max((sim - 0.6) / 0.2, 0), 1) * 10;
const recall = (strong: string[], pos: Map<string, number>) => ({
  strong_listed: strong.filter((i) => pos.has(i)).length, strong_top50: strong.filter((i) => (pos.get(i) ?? 1e9) <= 50).length,
  strong_top200: strong.filter((i) => (pos.get(i) ?? 1e9) <= 200).length, strong_top3000: strong.filter((i) => (pos.get(i) ?? 1e9) <= SNAP_DEPTH).length,
  strong_ranks: strong.map((i) => pos.get(i) == null ? null : Math.round(pos.get(i)!)),
});

const [cmd, dir] = process.argv.slice(2);
if (cmd === "emit") { emit(dir); } else if (cmd === "proxy-sql") proxySql(dir); else if (cmd === "run") run(dir); else { console.error("usage: validate-rank-all.ts emit|run <dir>"); process.exit(1); }
