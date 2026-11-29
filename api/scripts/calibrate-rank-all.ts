/**
 * Measure Rank all against the product's own AI evaluation for ONE real profile, then calibrate the scoring.
 * Calibrates the rank-all scorer against AI labels for a profile you supply. Read-only on the database; the profile and every
 * per-job table stay in $OUT (a private temp dir), never in the repo. Only aggregates are meant to leave it.
 *
 *   USER_ID=<uuid> DATABASE_URL=... OUT=/private/dir node calibrate-rank-all.mjs scan      stream the scope, write $OUT/table.jsonl + scan.json
 *   ... sample    pick ~300 jobs in strata, fetch their text -> $OUT/sample.json
 *   ... label     score the sample with the product's evaluation prompt (batches of 20, Gemini pool) -> $OUT/labels.json (resumable)
 *   ... report    free vs Pro vs the AI: Spearman, overlap, recall -> stdout (aggregates)
 *   ... calibrate fit the scoring knobs on 70% of the labels, report on 30% (5 splits) -> stdout (aggregates)
 *
 * Run it from a bundle (esbuild --bundle --platform=node --format=esm --packages=external) inside the API image on the same
 * docker network, `nice -n 19`, memory-limited: nothing leaves the host but the Gemini calls. `label` needs the API's env
 * (GEMINI_API_KEYS, REDIS_URL, DATABASE_URL); it never prints keys.
 * ponytail: the scope SQL copies hardFilters() for the fields the owner's profile uses and throws on the rest; extend if a profile uses them.
 */
import { createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createReadStream } from 'node:fs';
import { Client } from 'pg';
import { matchScore, KNOBS, type Knobs, jobLevel, profileLevel as profileLevelOf, skillParts, skillSpellings, SIM_NEUTRAL, type MatchProfile } from '../src/saas/matchscore.ts';
import { rankList, positions, rng, pick, spearman, meanAbsDiff, topOverlap, estimateCount, wSpearman, wNdcg, proxyList, splitStrata, reweight, type Scored, type Labelled, type Judged } from './calib-lib.ts';

const OUT = process.env.OUT ?? '';
const USER_ID = process.env.USER_ID ?? '';
const MIN_SCORE_DEFAULT = 70, SNAP_DEPTH = 3000, PER_COMPANY = 5, YOE_SLACK = 2;
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

export interface Row {
  id: string; gk: string; co: string; t: string; sk: string[]; y0: number | null; y1: number | null; sen: string | null;
  wt: string | null; cc: string | null; ca: number; sim: number | null; dl: number; d?: string; fp?: 1;
}

/** The product's keywordQuery (matching.ts): terms ORed, operators dropped. */
const keywordQuery = (terms: string[]) =>
  [...new Set(terms.map((t) => t.replace(/["'()|&!<>:*\\-]/g, ' ').replace(/\bor\b/gi, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean))].join(' or ');

async function loadProfile(c: Client) {
  const { rows } = await c.query(
    `SELECT p.profile, p.updated_at, e.embedding::text AS vec, e.created_at AS emb_at
     FROM user_profiles p LEFT JOIN profile_embeddings e ON e.user_id = p.user_id WHERE p.user_id = $1`, [USER_ID]);
  if (!rows[0]) throw new Error('no profile');
  return rows[0] as { profile: any; updated_at: Date; vec: string | null; emb_at: Date | null };
}

/** Scope = India or remote, plus the product's hard filters for the fields this profile sets. */
function scopeSql(p: any, next: (v: unknown) => string): string {
  for (const k of ['country', 'work_mode', 'open_to', 'preferred_cities']) if (p[k]) throw new Error(`profile sets ${k}: extend scopeSql`);
  let w = `j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND (j.country_code = 'IN' OR j.workplace_type = 'remote')`;
  if (p.excludes?.length) {
    const ex = next(p.excludes.map((t: string) => `%${t.replace(/[\\%_]/g, '\\$&')}%`));
    w += ` AND NOT (j.title ILIKE ANY(${ex}::text[]) OR j.company ILIKE ANY(${ex}::text[]))`;
  }
  const yoe = p.total_yoe ?? (p.fresher ? 0 : undefined);
  if (yoe !== undefined) {
    const y = next(yoe);
    w += ` AND (j.yoe_min IS NULL OR j.yoe_min <= ${y}::numeric + ${YOE_SLACK}) AND (j.yoe_max IS NULL OR j.yoe_max >= ${y}::numeric - ${YOE_SLACK})`;
  }
  return w;
}

async function scan() {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query('SET default_transaction_read_only = on');
  const { profile, updated_at, vec, emb_at } = await loadProfile(c);
  writeFileSync(`${OUT}/profile.json`, JSON.stringify(profile), { mode: 0o600 });
  const params: unknown[] = [];
  const next = (v: unknown) => `$${params.push(v)}`;
  const where = scopeSql(profile, next);

  // The free worker's pools, exactly: the 3000 newest skills-overlap rows and the 3000 newest title matches.
  const parts = skillParts(profile.skills ?? []).slice(0, 30);
  const spellings = skillSpellings(parts), titleQuery = keywordQuery([...(profile.target_roles ?? []), ...parts]);
  const free = new Set<string>();
  const pools: [string, unknown[]][] = [];
  if (spellings.length) pools.push([`AND j.skills && $${params.length + 1}::text[]`, [spellings]]);
  if (titleQuery) pools.push([`AND to_tsvector('english', coalesce(j.title, '')) @@ websearch_to_tsquery('english', $${params.length + 1})`, [titleQuery]]);
  for (const [cond, extra] of pools) {
    const { rows } = await c.query(`SELECT j.id FROM jobs j WHERE ${where} ${cond} ORDER BY j.created_at DESC LIMIT ${SNAP_DEPTH}`, [...params, ...extra]);
    for (const r of rows) free.add(r.id);
  }

  const vp = vec ? `$${params.length + 1}` : null;
  const sql = `SELECT j.id, COALESCE(j.group_id, j.id::text) gk, j.company, j.title, j.skills, j.yoe_min, j.yoe_max, j.seniority,
      j.workplace_type, j.country_code, j.created_at,
      ${vp ? `1 - (e.embedding <=> ${vp}::vector)` : 'NULL::float'} AS sim,
      length(coalesce(j.cleaned_description, j.raw_description, '')) AS dl,
      CASE WHEN coalesce(cardinality(j.skills), 0) = 0 THEN left(coalesce(j.cleaned_description, j.raw_description, ''), 4000) END AS d
    FROM jobs j LEFT JOIN job_embeddings e ON e.job_id = j.id WHERE ${where}`;
  await c.query('BEGIN');
  await c.query("SET LOCAL statement_timeout = '600s'");
  await c.query(`DECLARE cur NO SCROLL CURSOR FOR ${sql}`, vec ? [...params, vec] : params);
  const out = createWriteStream(`${OUT}/table.jsonl`, { mode: 0o600 });
  let n = 0, withSim = 0;
  for (;;) {
    const { rows } = await c.query('FETCH 5000 FROM cur');
    if (!rows.length) break;
    for (const r of rows) {
      const row: Row = {
        id: r.id, gk: r.gk, co: r.company, t: r.title, sk: r.skills ?? [], y0: r.yoe_min, y1: r.yoe_max, sen: r.seniority, wt: r.workplace_type,
        cc: r.country_code, ca: new Date(r.created_at).getTime(), sim: r.sim == null ? null : Number(r.sim), dl: Number(r.dl), ...(r.d ? { d: r.d } : {}), ...(free.has(r.id) ? { fp: 1 as const } : {}),
      };
      if (row.sim !== null) withSim++;
      out.write(JSON.stringify(row) + '\n');
      n++;
    }
    await new Promise((r) => setTimeout(r, 25)); // yield: keep a shared database responsive
  }
  await c.query('COMMIT');
  await new Promise((r) => out.end(r));
  await c.end();
  const meta = {
    scope_rows: n, with_embedding: withSim, free_pool_rows: free.size, profile_skills: (profile.skills ?? []).length, target_roles: (profile.target_roles ?? []).length,
    total_yoe: profile.total_yoe, min_score: profile.min_score ?? MIN_SCORE_DEFAULT, embedding_fresh: Boolean(vec && emb_at && emb_at >= updated_at),
  };
  writeFileSync(`${OUT}/scan.json`, JSON.stringify(meta, null, 1));
  console.log(JSON.stringify(meta));
}

// ---------------------------------------------------------------- scoring and lists

const readJson = (f: string) => JSON.parse(readFileSync(`${OUT}/${f}`, 'utf8'));
async function eachRow(cb: (r: Row) => void) {
  const rl = createInterface({ input: createReadStream(`${OUT}/table.jsonl`), crlfDelay: Infinity });
  for await (const line of rl) if (line) cb(JSON.parse(line) as Row);
}
const jobOf = (r: Row, withDesc = false) => ({ title: r.t, skills: r.sk, yoe_min: r.y0, yoe_max: r.y1, seniority: r.sen, ...(withDesc && r.d ? { description: r.d } : {}) });

/** A scoring variant: the score shown (with similarity) and the gate score (without) for one row. */
export type ScoreFn = (p: MatchProfile, r: Row, hasVec: boolean) => { shown: number; gate: number };
/** Today's product scoring: columns only; Pro adds the embedding bonus, a job with no embedding gets SIM_NEUTRAL. */
export const baseline: ScoreFn = (p, r, hasVec) => {
  const gate = matchScore(p, jobOf(r), null).match;
  return { gate, shown: hasVec ? matchScore(p, jobOf(r), r.sim ?? SIM_NEUTRAL).match : gate };
};

export interface Table { rows: Scored[]; raw: Map<string, Row> }
/** Scores the whole scope with `fn`. Keeps the light Scored rows only (and the full rows `keep` asks for). */
async function scoreAll(p: MatchProfile, hasVec: boolean, fn: ScoreFn, keep?: Set<string>) {
  const pro: Scored[] = [], free: Scored[] = [], raw = new Map<string, Row>(), pool = new Set<string>();
  await eachRow((r) => {
    const s = fn(p, r, hasVec), base = { id: r.id, gk: r.gk, co: r.co, t: r.t, ca: r.ca };
    pro.push({ ...base, shown: s.shown, gate: s.gate, sim: r.sim ?? (hasVec ? SIM_NEUTRAL : null) });
    free.push({ ...base, shown: s.gate, gate: s.gate, sim: null });
    if (r.fp) pool.add(r.id);
    if (keep?.has(r.id)) raw.set(r.id, r);
  });
  return { pro, free, raw, pool };
}
const lists = (pro: Scored[], free: Scored[], pool: Set<string>, minScore: number) => ({
  proList: rankList(pro, minScore), freeList: rankList(free, minScore, SNAP_DEPTH, PER_COMPANY, (r) => pool.has(r.id)),
});

// ---------------------------------------------------------------- sample

interface Stratum { name: string; ids: string[]; n: number }
async function sample() {
  const profile = readJson('profile.json') as MatchProfile & { min_score?: number };
  const meta = readJson('scan.json');
  const min = meta.min_score as number, hasVec = meta.with_embedding > 0;
  const { pro, free, pool } = await scoreAll(profile, hasVec, baseline);
  const { proList, freeList } = lists(pro, free, pool, min);
  const rand = rng(20261113);
  const proPos = positions(proList), freePos = positions(freeList);
  // Disagreement: |log rank_free - log rank_pro|, an unlisted job counting as depth+1.
  const dis = (id: string) => Math.abs(Math.log((freePos.get(id) ?? SNAP_DEPTH + 1)) - Math.log((proPos.get(id) ?? SNAP_DEPTH + 1)));
  const disIds = [...new Set([...proList.slice(0, 600), ...freeList.slice(0, 600)])].sort((a, b) => dis(b) - dis(a) || a.localeCompare(b));
  const taken = new Set<string>(), universe = pro.map((r) => r.id);
  const take = (name: string, cand: string[], n: number, census = false): Stratum => {
    const ids = cand.filter((id) => !taken.has(id));
    const chosen = census ? ids.slice(0, n) : pick(ids, n, rand);
    const size = census ? chosen.length : ids.length;
    chosen.forEach((id) => taken.add(id));
    return { name, ids: chosen, n: size };
  };
  // Strata are disjoint in this order; a stratum's weight is (its population) / (its labelled count).
  const byId = new Map(pro.map((r) => [r.id, r]));
  const A = take('pro_top50', proList.slice(0, 50), 50, true);
  const B = take('free_top50', freeList.slice(0, 50), 50, true);
  const F = take('disagree', disIds, 45, true);
  const popOf = (name: string, cand: string[], n: number) => { const s = take(name, cand, n); return s; };
  // Populations for sampled strata must exclude census strata but not each other's samples: compute them before sampling.
  const census = new Set(taken);
  const pops: Record<string, string[]> = {
    pro_51_199: proList.slice(50, 199), pro_200_1000: proList.slice(199, 1000),
    gate_hidden_50_69: pro.filter((r) => r.gate >= 50 && r.gate < min).map((r) => r.id),
    low_30_49: pro.filter((r) => r.gate >= 30 && r.gate < 50).map((r) => r.id),
  };
  const claimed = new Set<string>(census);
  const strata: (Stratum & { pop: number })[] = [];
  for (const [name, n] of [['pro_51_199', 20], ['pro_200_1000', 40], ['gate_hidden_50_69', 40], ['low_30_49', 20]] as const) {
    const cand = pops[name].filter((id) => !claimed.has(id));
    const chosen = pick(cand, n, rand);
    cand.forEach((id) => claimed.add(id));
    chosen.forEach((id) => taken.add(id));
    strata.push({ name, ids: chosen, n: chosen.length, pop: cand.length });
  }
  const rest = universe.filter((id) => !claimed.has(id));
  const E = pick(rest, 50, rand);
  E.forEach((id) => taken.add(id));
  strata.push({ name: 'random_rest', ids: E, n: E.length, pop: rest.length });
  for (const s of [A, B, F]) strata.unshift({ ...s, pop: s.n });
  void popOf; void byId;

  const chosenIds = strata.flatMap((s) => s.ids);
  const { analyze: _a } = { analyze: 0 }; void _a;
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query('SET default_transaction_read_only = on');
  const { payLpa } = await import('../src/saas/ai.ts');
  const { rows } = await c.query(
    `SELECT id::text, title, company, location, left(coalesce(cleaned_description, raw_description, ''), 4000) AS description, structured_metadata AS meta
     FROM jobs WHERE id = ANY($1::uuid[])`, [chosenIds]);
  await c.end();
  const text = new Map(rows.map((r) => [r.id, { id: r.id, title: r.title, company: r.company, location: r.location, description: r.description, pay_lpa: payLpa(r.meta) }]));
  const stratumOf = new Map<string, { name: string; weight: number }>();
  for (const s of strata) for (const id of s.ids) stratumOf.set(id, { name: s.name, weight: s.pop / Math.max(s.n, 1) });
  const jobs = chosenIds.filter((id) => text.has(id)).map((id) => ({ ...text.get(id)!, ...stratumOf.get(id)! }));
  writeFileSync(`${OUT}/sample.json`, JSON.stringify(jobs), { mode: 0o600 });
  console.log(JSON.stringify({ sampled: jobs.length, strata: strata.map((s) => ({ name: s.name, n: s.n, pop: s.pop })), pro_list: proList.length, free_list: freeList.length }));
}

// ---------------------------------------------------------------- label (the product's own evaluation)

/**
 * The product's evaluation, minus its billing: the same prompt (evaluatePrompt, the profile as the web sends it), the same
 * Gemini slot pool and the same parser as POST /v1/ai/evaluate, 20 jobs a call. Nothing is written to the database (no credit
 * or ai_requests rows). A 429 / unavailable pool is waited out, never hammered. Resumable: finished batches stay in labels.json.
 */
async function label() {
  const { evaluatePrompt, parseEvaluations, geminiClient, MAX_OUTPUT } = await import('../src/saas/ai.ts');
  const { getDetails } = await import('../src/saas/sync.ts');
  const { namesOf } = await import('../src/saas/pii-redact.ts');
  const web = (await getDetails(USER_ID)).details as { profile?: unknown } | null;
  if (!web?.profile) throw new Error('no synced web profile');
  const names = namesOf(web.profile);
  const jobs: any[] = readJson('sample.json');
  const rand = rng(7);
  // 300 = 15 calls of 20: drop two random-rest jobs and fold their weight into the rest of that stratum.
  const rr = jobs.filter((j) => j.name === 'random_rest');
  const dropped = new Set(rr.length > 2 && jobs.length === 302 ? pick(rr, 2, rand).map((j) => j.id) : []);
  const keep = jobs.filter((j) => !dropped.has(j.id));
  if (dropped.size) for (const j of keep) if (j.name === 'random_rest') j.weight *= rr.length / (rr.length - dropped.size);
  const order = pick(keep, keep.length, rand); // shuffled: a batch mixes strata
  const file = `${OUT}/labels.json`;
  const done: Record<string, any> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const log: any[] = existsSync(`${OUT}/label-log.json`) ? JSON.parse(readFileSync(`${OUT}/label-log.json`, 'utf8')) : [];
  const model = geminiClient();
  const todo = order.filter((j) => !done[j.id]);
  for (let i = 0; i < todo.length; i += 20) {
    const batch = todo.slice(i, i + 20);
    const ids = batch.map((j) => j.id);
    for (let attempt = 1; ; attempt++) {
      try {
        const t0 = Date.now();
        const prompt = evaluatePrompt(web.profile, batch.map(({ id, title, company, location, description, pay_lpa }) => ({ id, title, company, location, description, pay_lpa })));
        const r = await model.generateJson(prompt, MAX_OUTPUT.scorePerJob * batch.length + 200, 'default', 'evaluate', names);
        const parsed = parseEvaluations(r.text, ids);
        for (const e of parsed) done[e.id] = { score: e.score, verdict: e.verdict, reason: e.reason, matches: e.matches, gaps: e.gaps, name: batch.find((j) => j.id === e.id)?.name, weight: batch.find((j) => j.id === e.id)?.weight };
        log.push({ batch: log.length + 1, jobs: batch.length, scored: parsed.length, model: r.model, attempts: r.attempts, trail: r.trail, ms: Date.now() - t0, tokensIn: r.tokensIn, tokensOut: r.tokensOut });
        writeFileSync(file, JSON.stringify(done), { mode: 0o600 });
        writeFileSync(`${OUT}/label-log.json`, JSON.stringify(log), { mode: 0o600 });
        console.log(`batch ${log.length}: ${parsed.length}/${batch.length} scored, ${r.model}, ${r.attempts} attempt(s)`);
        break;
      } catch (e: any) {
        log.push({ batch: log.length + 1, jobs: batch.length, error: String(e?.constructor?.name ?? 'Error'), attempt });
        writeFileSync(`${OUT}/label-log.json`, JSON.stringify(log), { mode: 0o600 });
        console.log(`batch failed (${e?.constructor?.name}), attempt ${attempt}`);
        if (attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, 90_000 * attempt)); // wait it out
      }
    }
    await new Promise((r) => setTimeout(r, 6_000));
  }
  console.log(JSON.stringify({ labelled: Object.keys(done).length, requests: log.length }));
}

// ---------------------------------------------------------------- report

const ks = [10, 20, 50, 100, 200, 1000];
/** Loads labels with their stratum weights: [{id, ai, name, weight}] */
const loadLabels = (): Labelled[] => Object.entries(readJson('labels.json') as Record<string, any>).map(([id, l]) => ({ id, ai: l.score as number, stratum: l.name as string, weight: l.weight as number }));

/** Bootstrap (within strata) 90% interval of f(labels). */
function boot(labels: Labelled[], f: (l: Labelled[]) => number, iters = 400) {
  const by = new Map<string, Labelled[]>();
  for (const l of labels) (by.get(l.stratum) ?? by.set(l.stratum, []).get(l.stratum)!).push(l);
  const rand = rng(99), out: number[] = [];
  for (let b = 0; b < iters; b++) {
    const draw: Labelled[] = [];
    for (const g of by.values()) for (let i = 0; i < g.length; i++) draw.push(g[Math.floor(rand() * g.length)]);
    const v = f(draw);
    if (Number.isFinite(v)) out.push(v);
  }
  out.sort((a, b) => a - b);
  return out.length ? [out[Math.floor(out.length * 0.05)], out[Math.floor(out.length * 0.95)]] : [NaN, NaN];
}
const r1 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const r3 = (v: number) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

/** The three modes' lists + the labelled jobs' scores under `fn`; shared by report and calibrate. */
async function evaluateVariant(fn: ScoreFn, profile: MatchProfile, min: number, hasVec: boolean, labels: Labelled[], opts: { fullLists?: boolean } = {}) {
  void opts;
  const { pro, free, pool } = await scoreAll(profile, hasVec, fn);
  const noEmb = pro.map((r) => ({ ...r, shown: r.gate, sim: null }));
  const proList = rankList(pro, min), freeList = rankList(free, min, SNAP_DEPTH, PER_COMPANY, (r) => pool.has(r.id)), noEmbList = rankList(noEmb, min);
  const idx = new Map(pro.map((r, i) => [r.id, i]));
  return { pro, free, pool, noEmb, proList, freeList, noEmbList, idx, labels };
}

function metrics(E: Awaited<ReturnType<typeof evaluateVariant>>, labels: Labelled[], cut: number) {
  const ai = labels.map((l) => l.ai);
  const at = (arr: Scored[], key: 'shown' | 'gate') => labels.map((l) => arr[E.idx.get(l.id)!][key]);
  const modes: Record<string, { score: number[]; list: string[]; gateOnly: boolean }> = {
    free: { score: at(E.free, 'shown'), list: E.freeList, gateOnly: false },
    pro: { score: at(E.pro, 'shown'), list: E.proList, gateOnly: false },
    pro_no_embedding: { score: at(E.noEmb, 'shown'), list: E.noEmbList, gateOnly: false },
  };
  const strongTotal = estimateCount(labels, cut);
  const out: Record<string, any> = { labelled: labels.length, ai_strong_labelled: labels.filter((l) => l.ai >= cut).length, est_strong_in_scope: Math.round(strongTotal) };
  for (const [name, m] of Object.entries(modes)) {
    const pos = positions(m.list);
    const o: Record<string, any> = { spearman_all: r3(spearman(m.score, ai)), mean_abs_diff: r1(meanAbsDiff(m.score, ai)), listed: m.list.length };
    for (const k of ks) {
      const inTop = (l: Labelled) => (pos.get(l.id) ?? Infinity) <= k;
      const hit = estimateCount(labels, cut, inTop);
      o[`strong_in_top${k}`] = r1(hit); o[`recall_top${k}`] = r3(hit / strongTotal);
      const topLabelled = labels.filter(inTop);
      o[`mean_ai_top${k}`] = topLabelled.length ? r1(topLabelled.reduce((s, l) => s + l.ai * l.weight, 0) / topLabelled.reduce((s, l) => s + l.weight, 0)) : null;
    }
    const listedStrong = estimateCount(labels, cut, (l) => pos.has(l.id));
    o.recall_listed = r3(listedStrong / strongTotal);
    out[name] = o;
  }
  const gate = (l: Labelled) => E.pro[E.idx.get(l.id)!].gate >= 70;
  out.recall_gate70 = r3(estimateCount(labels, cut, gate) / strongTotal);
  out.recall_gate50 = r3(estimateCount(labels, cut, (l) => E.pro[E.idx.get(l.id)!].gate >= 50) / strongTotal);
  out.list_sizes = { free: E.freeList.length, pro: E.proList.length, pro_no_embedding: E.noEmbList.length };
  out.overlap_free_vs_pro = Object.fromEntries([10, 20, 50, 100].map((k) => [`top${k}`, topOverlap(E.freeList, E.proList, k)]));
  out.overlap_pro_vs_noemb = Object.fromEntries([10, 20, 50, 100].map((k) => [`top${k}`, topOverlap(E.proList, E.noEmbList, k)]));
  return out;
}

async function report() {
  const profile = readJson('profile.json') as MatchProfile;
  const meta = readJson('scan.json'), min = Number(process.env.MIN ?? meta.min_score), hasVec = meta.with_embedding > 0;
  const labels = loadLabels();
  const E = await evaluateVariant(baseline, profile, min, hasVec, labels);
  const out: Record<string, any> = { min_score_used: min, scope: meta.scope_rows, with_embedding: meta.with_embedding, free_pool_rows: meta.free_pool_rows };
  for (const cut of [80, 70]) out[`ai_${cut}`] = metrics(E, labels, cut);
  // Intervals on the headline numbers (80+): recall in each mode's top 200 / 1000 and Spearman on the whole sample.
  const pp = positions(E.proList), fp = positions(E.freeList);
  const rec = (pos: Map<string, number>, k: number) => (ls: Labelled[]) => estimateCount(ls, 80, (l) => (pos.get(l.id) ?? Infinity) <= k) / estimateCount(ls, 80);
  out.ci90_recall80 = { pro_top200: boot(labels, rec(pp, 200)).map(r3), pro_top1000: boot(labels, rec(pp, 1000)).map(r3), free_top200: boot(labels, rec(fp, 200)).map(r3), free_top1000: boot(labels, rec(fp, 1000)).map(r3) };
  // AI score by stratum (weighted share strong, mean AI).
  const sl = readJson('labels.json') as Record<string, any>;
  const byStratum: Record<string, any> = {};
  for (const l of labels) { const g = (byStratum[l.stratum] ??= { n: 0, ai_sum: 0, s80: 0, s70: 0, weight: l.weight }); g.n++; g.ai_sum += l.ai; if (l.ai >= 80) g.s80++; if (l.ai >= 70) g.s70++; }
  out.by_stratum = Object.fromEntries(Object.entries(byStratum).map(([k, g]: [string, any]) => [k, { n: g.n, pop: Math.round(g.n * g.weight), mean_ai: r1(g.ai_sum / g.n), ai80: g.s80, ai70: g.s70 }]));
  out.ai_distribution = { n: labels.length, ge80: labels.filter((l) => l.ai >= 80).length, ge70: labels.filter((l) => l.ai >= 70).length, ge55: labels.filter((l) => l.ai >= 55).length, mean: r1(labels.reduce((s, l) => s + l.ai, 0) / labels.length) };
  void sl;
  console.log(JSON.stringify(out, null, 1));
}

// ---------------------------------------------------------------- causes of disagreement

/** Counts only: why Pro and the AI disagree on the labelled jobs (false positives in the list, strong jobs the gate hides). */
async function causes() {
  const profile = readJson('profile.json') as MatchProfile;
  const meta = readJson('scan.json'), min = meta.min_score as number, hasVec = meta.with_embedding > 0;
  const lab = readJson('labels.json') as Record<string, any>;
  const sampleJobs = new Map((readJson('sample.json') as any[]).map((j) => [j.id, j]));
  const keep = new Set(Object.keys(lab));
  const { pro, raw } = await scoreAll(profile, hasVec, baseline, keep);
  const byId = new Map(pro.map((r) => [r.id, r]));
  const me = profile.total_yoe, roleWords = new Set((profile.target_roles ?? []).flatMap((r) => r.toLowerCase().split(/[^a-z0-9+#]+/)).filter((w) => w.length > 2));
  const re = {
    clearance: /clearance|citizen|visa|work authori[sz]ation|green card|security check/i,
    mobile: /android|\bios\b|swift|kotlin|flutter|react native|mobile/i,
    domain: /domain|industry|sector|healthcare|banking|fintech|telecom|automotive|embedded|firmware|hardware|sap\b|salesforce|mainframe|cobol/i,
    location: /location|on-?site|relocat|hybrid|office|remote|timezone|time zone/i,
    experience: /years|experience level|seniority|senior|junior|staff|lead|principal|director|manager/i,
    skills_gap: /missing|lacks?|no (?:direct |explicit )?(?:experience|mention)|not (?:mentioned|listed)|does not (?:list|mention|have)/i,
  };
  type Acc = { n: number; w: number; c: Record<string, number>; words: Record<string, number> };
  const mk = (): Acc => ({ n: 0, w: 0, c: {}, words: {} });
  const sets = { false_positive_in_gate_ai_lt55: mk(), strong_hidden_by_gate_ai_ge80: mk(), strong_hidden_by_gate_ai_ge70_below60: mk(), disagree_stratum: mk() };
  const bump = (a: Acc, k: string, w: number) => { a.c[k] = (a.c[k] ?? 0) + 1; void w; };
  for (const [id, l] of Object.entries(lab)) {
    const r = byId.get(id)!, row = raw.get(id)!, sj = sampleJobs.get(id);
    const inGate = r.gate >= min;
    const sel: (keyof typeof sets)[] = [];
    if (inGate && l.score < 55) sel.push('false_positive_in_gate_ai_lt55');
    if (!inGate && l.score >= 80) sel.push('strong_hidden_by_gate_ai_ge80');
    if (!inGate && r.gate < 60 && l.score >= 70) sel.push('strong_hidden_by_gate_ai_ge70_below60');
    if (l.name === 'disagree') sel.push('disagree_stratum');
    if (!sel.length) continue;
    const text = `${(l.gaps ?? []).join(' ')} ${l.reason ?? ''}`;
    const jl = jobLevel(row.t, row.sen);
    const causeList: string[] = [];
    if (me !== undefined && jl !== null && jl >= profileLevelOf(me) + 1) causeList.push('job_level_above_profile');
    if (me !== undefined && jl !== null && jl <= profileLevelOf(me) - 1) causeList.push('job_level_below_profile');
    for (const [k, rx] of Object.entries(re)) if (rx.test(text)) causeList.push(`ai_mentions_${k}`);
    if (!row.sk.length) causeList.push('no_skills_column');
    if ((sj?.description ?? '').length < 300) causeList.push('description_under_300_chars');
    const tw = row.t.toLowerCase().split(/[^a-z0-9+#]+/);
    if (!tw.some((w) => roleWords.has(w))) causeList.push('title_shares_no_role_word');
    if ((l.matches ?? []).length >= 3 && matchScore(profile, jobOf(row), null).skills_matched! <= 1) causeList.push('ai_sees_3plus_matches_columns_see_le1');
    if (row.cc !== 'IN') causeList.push('remote_outside_india');
    for (const k of sel) {
      const a = sets[k]; a.n++; a.w += l.weight;
      for (const c of causeList) bump(a, c, l.weight);
      for (const w of new Set(tw.filter((x) => x.length > 2))) a.words[w] = (a.words[w] ?? 0) + 1;
    }
  }
  const out: Record<string, any> = {};
  for (const [k, a] of Object.entries(sets)) {
    out[k] = { n: a.n, est_population: Math.round(a.w), causes: Object.fromEntries(Object.entries(a.c).sort((x, y) => y[1] - x[1])),
      common_title_words: Object.fromEntries(Object.entries(a.words).filter(([, v]) => v >= 3).sort((x, y) => y[1] - x[1]).slice(0, 15)) };
  }
  console.log(JSON.stringify(out, null, 1));
}

// ---------------------------------------------------------------- calibration

export interface Params {
  simBonus: number; simLow: number; seniorityUp: number; seniorityMax: number; seniorityDown: number; skillCap: number;
  /** Index into WEIGHTS. */ wi: number; titleIgnoreLevel: 0 | 1; /** Description fallback for jobs with no skills list. */ desc: 0 | 1; fallbackSkills: number;
}
/** [skills, title, experience]; the first is today's. */
const WEIGHTS: [number, number, number][] = [[0.5, 0.3, 0.2], [0.6, 0.25, 0.15], [0.4, 0.4, 0.2], [0.5, 0.2, 0.3], [0.4, 0.3, 0.3], [0.6, 0.3, 0.1], [0.5, 0.4, 0.1], [0.7, 0.2, 0.1], [0.3, 0.5, 0.2]];
const P0: Params = { simBonus: KNOBS.simBonus, simLow: KNOBS.simLow, seniorityUp: KNOBS.seniorityUp, seniorityMax: KNOBS.seniorityMax, seniorityDown: KNOBS.seniorityDown, skillCap: KNOBS.skillCap, wi: 0, titleIgnoreLevel: 0, desc: 0, fallbackSkills: KNOBS.fallbackSkills };
const knobsOf = (q: Params): Knobs => ({
  ...KNOBS, simBonus: q.simBonus, simLow: q.simLow, seniorityUp: q.seniorityUp, seniorityMax: q.seniorityMax, seniorityDown: q.seniorityDown, skillCap: q.skillCap,
  wSkills: WEIGHTS[q.wi][0], wTitle: WEIGHTS[q.wi][1], wExperience: WEIGHTS[q.wi][2], titleIgnoreLevel: Boolean(q.titleIgnoreLevel), fallbackSkills: q.fallbackSkills,
});
const variant = (q: Params): ScoreFn => {
  const k = knobsOf(q);
  return (p, r, hasVec) => {
    const job = jobOf(r, Boolean(q.desc)), gate = matchScore(p, job, null, k).match;
    return { gate, shown: hasVec ? matchScore(p, job, r.sim ?? SIM_NEUTRAL, k).match : gate };
  };
};
/** Knob groups: tested alone, then added greedily. Each lists its parameters' candidate values (today's value included). */
const GROUPS: Record<string, Partial<Record<keyof Params, number[]>>> = {
  seniority: { seniorityUp: [0, 6, 12, 18, 24], seniorityMax: [24, 36, 48], seniorityDown: [0, 5, 10, 15] },
  embedding: { simBonus: [0, 5, 10, 15, 20, 25], simLow: [0.5, 0.55, 0.6, 0.65] },
  skill_bar: { skillCap: [6, 8, 10, 12] },
  weights: { wi: WEIGHTS.map((_, i) => i) },
  title_level_words: { titleIgnoreLevel: [0, 1] },
  description_fallback: { desc: [0, 1], fallbackSkills: [4, 8, 12] },
};

interface Lab extends Labelled { row: Row }
const ksProxy = [200, 1000];
/** Judged labels under a variant: weights come from `w`. */
const judge = (p: MatchProfile, hasVec: boolean, labs: (Lab & { w: number })[], q: Params): Judged[] => {
  const fn = variant(q);
  return labs.map((l) => { const s = fn(p, l.row, hasVec); return { id: l.id, ai: l.ai, w: l.w, stratum: l.stratum, shown: s.shown, gate: s.gate }; });
};
const rows80 = (js: Judged[], region: Set<string>) => {
  const R = js.filter((j) => region.has(j.id));
  return wSpearman(R.map((j) => j.shown), R.map((j) => j.ai), R.map((j) => j.w));
};
/** What the fit maximizes: the population-weighted nDCG over every labelled job (see wNdcg). */
const objective = (js: Judged[]) => wNdcg(js);
/** The numbers a variant is compared on, all label-only estimates (population-weighted). */
function proxyMetrics(js: Judged[], region: Set<string>, min: number) {
  const g = proxyList(js, min, 80, ksProxy), g0 = proxyList(js, 0, 80, ksProxy), g70 = proxyList(js, min, 70, ksProxy);
  return {
    ndcg: wNdcg(js), spearman_region: rows80(js, region), spearman_all: wSpearman(js.map((j) => j.shown), js.map((j) => j.ai), js.map((j) => j.w)),
    recall80_top200: g.recall200, recall80_top1000: g.recall1000, recall80_top1000_nogate: g0.recall1000, mean_ai_top200_nogate: g0.meanAi200,
    recall70_top1000: g70.recall1000, listed: g.listed,
  };
}
type PM = ReturnType<typeof proxyMetrics>;
const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

/** Coordinate descent over the groups' parameters on `train`, maximizing the region Spearman. */
function fit(p: MatchProfile, hasVec: boolean, train: (Lab & { w: number })[], region: Set<string>, groups: string[], start: Params): Params {
  let best = { ...start }, bestScore = objective(judge(p, hasVec, train, best));
  for (let pass = 0; pass < 2; pass++) {
    let moved = false;
    for (const g of groups) for (const [key, grid] of Object.entries(GROUPS[g]) as [keyof Params, number[]][]) {
      for (const v of grid) {
        if (v === best[key]) continue;
        const cand = { ...best, [key]: v } as Params, sc = objective(judge(p, hasVec, train, cand));
        if (sc > bestScore + 0.002) { best = cand; bestScore = sc; moved = true; } // a gain under 0.002 is noise: keep today's value
      }
    }
    if (!moved) break;
  }
  return best;
}

async function calibrate() {
  const profile = readJson('profile.json') as MatchProfile;
  const meta = readJson('scan.json'), min = meta.min_score as number, hasVec = meta.with_embedding > 0;
  const lab = readJson('labels.json') as Record<string, any>;
  const ids = new Set(Object.keys(lab)), rows = new Map<string, Row>();
  await eachRow((r) => { if (ids.has(r.id)) rows.set(r.id, r); });
  const labs: (Lab & { w: number })[] = [...ids].map((id) => ({ id, ai: lab[id].score, stratum: lab[id].name, weight: lab[id].weight, w: lab[id].weight, row: rows.get(id)! }));
  // The region the ranking decides: jobs today's gate score puts at 50 or more.
  const base = judge(profile, hasVec, labs, P0), region = new Set(base.filter((j) => j.gate >= 50).map((j) => j.id));
  const out: Record<string, any> = { labelled: labs.length, region_labelled: region.size, baseline_all_labels: proxyMetrics(base, region, min) };
  // The gate: how good are the jobs in each band of today's gate score (no embedding)? Estimated for the whole scope.
  const bands: [number, number][] = [[85, 101], [70, 85], [65, 70], [60, 65], [55, 60], [50, 55], [40, 50], [30, 40], [0, 30]];
  const bandStat = (ls: typeof base) => ({
    pop: Math.round(ls.reduce((t, j) => t + j.w, 0)), n: ls.length,
    mean_ai: ls.length ? r1(ls.reduce((t, j) => t + j.ai * j.w, 0) / ls.reduce((t, j) => t + j.w, 0)) : null,
    share_ai70: ls.length ? r3(ls.filter((j) => j.ai >= 70).reduce((t, j) => t + j.w, 0) / ls.reduce((t, j) => t + j.w, 0)) : null,
    share_ai80: ls.length ? r3(ls.filter((j) => j.ai >= 80).reduce((t, j) => t + j.w, 0) / ls.reduce((t, j) => t + j.w, 0)) : null,
  });
  out.gate_bands = Object.fromEntries(bands.map(([lo, hi]) => [`${lo}-${hi - 1}`, bandStat(base.filter((j) => j.gate >= lo && j.gate < hi))]));
  out.gate_cumulative = Object.fromEntries([70, 65, 60, 55, 50].map((g) => [`gate>=${g}`, { ...bandStat(base.filter((j) => j.gate >= g)), recall_ai80: r3(base.filter((j) => j.gate >= g && j.ai >= 80).reduce((t, j) => t + j.w, 0) / base.filter((j) => j.ai >= 80).reduce((t, j) => t + j.w, 0)), recall_ai70: r3(base.filter((j) => j.gate >= g && j.ai >= 70).reduce((t, j) => t + j.w, 0) / base.filter((j) => j.ai >= 70).reduce((t, j) => t + j.w, 0)) }]));
  const gateOf = new Map(base.map((j) => [j.id, j.gate])), asLab = base.map((j) => ({ id: j.id, ai: j.ai, stratum: j.stratum, weight: j.w }));
  out.gate_ci90 = Object.fromEntries([70, 65, 60, 55, 50].map((g) => [`gate>=${g}`, {
    recall_ai80: boot(asLab, (ls) => estimateCount(ls, 80, (l) => gateOf.get(l.id)! >= g) / estimateCount(ls, 80)).map(r3),
    share_ai70: boot(asLab, (ls) => estimateCount(ls, 70, (l) => gateOf.get(l.id)! >= g) / ls.filter((l) => gateOf.get(l.id)! >= g).reduce((t, l) => t + l.weight, 0)).map(r3),
    listed_pop: boot(asLab, (ls) => ls.filter((l) => gateOf.get(l.id)! >= g).reduce((t, l) => t + l.weight, 0)).map((v) => Math.round(v)),
  }]));
  const SEEDS = [11, 22, 33, 44, 55];
  const splits = SEEDS.map((sd) => splitStrata(labs, 0.3, rng(sd)));
  const evalOn = (test: typeof labs, q: Params) => proxyMetrics(judge(profile, hasVec, reweight(labs, test), q), region, min);
  const run = (name: string, groups: string[], greedy = false) => {
    const per: { picked: string[]; params: Partial<Params>; base: PM; fit: PM }[] = [];
    for (const { train, test } of splits) {
      const tr = reweight(labs, train);
      let q = P0, picked = groups;
      if (greedy) { // add groups one at a time while each adds >0.003 train Spearman
        picked = []; let cur = objective(judge(profile, hasVec, tr, P0));
        for (let step = 0; step < groups.length; step++) {
          let bestG: string | null = null, bestQ = q, bestS = cur + 0.003;
          for (const g of groups) { if (picked.includes(g)) continue; const cand = fit(profile, hasVec, tr, region, [...picked, g], q), sc = objective(judge(profile, hasVec, tr, cand)); if (sc > bestS) { bestS = sc; bestG = g; bestQ = cand; } }
          if (!bestG) break; picked.push(bestG); q = bestQ; cur = bestS;
        }
      } else q = fit(profile, hasVec, tr, region, groups, P0);
      const diff = Object.fromEntries((Object.keys(P0) as (keyof Params)[]).filter((k) => q[k] !== P0[k]).map((k) => [k, q[k]]));
      per.push({ picked, params: diff, base: evalOn(test, P0), fit: evalOn(test, q) });
    }
    const keys = Object.keys(per[0].base) as (keyof PM)[];
    const delta: Record<string, any> = {};
    for (const k of keys) {
      const d = per.map((x) => x.fit[k] - x.base[k]).filter(Number.isFinite);
      delta[k] = { base: r3(avg(per.map((x) => x.base[k]))), fit: r3(avg(per.map((x) => x.fit[k]))), delta: r3(avg(d)), splits_improved: d.filter((v) => v > 1e-9).length, splits_worse: d.filter((v) => v < -1e-9).length };
    }
    out[name] = { groups: picked(per), held_out: delta, params_per_split: per.map((x) => x.params) };
    function picked(pp: typeof per) { return greedy ? pp.map((x) => x.picked) : groups; }
  };
  for (const g of Object.keys(GROUPS)) run(`alone_${g}`, [g]);
  run('greedy_all', Object.keys(GROUPS), true);
  console.log(JSON.stringify(out, null, 1));
}

/**
 * The three synthetic profiles (validate-estimates.ts PROFILES) with their stored AI scores: does a variant that helps the real
 * profile hurt other kinds of profile? No owner data; run locally: `npx tsx scripts/calibrate-rank-all.ts synthetic <dir>` where
 * <dir> holds {backend,frontend,ml}.jobs.json and .ai-scores.json (the files validate-estimates.ts takes).
 */
async function synthetic(dir: string, extra: Record<string, Partial<Params>> = {}) {
  const { PROFILES } = await import('./validate-estimates.ts');
  const { jobSkills, jobYears } = await import('../src/saas/matchscore.ts');
  const variants: Record<string, Partial<Params>> = { baseline: {}, ...Object.fromEntries(WEIGHTS.slice(1).map((_, i) => [`weights_${WEIGHTS[i + 1].join('/')}`, { wi: i + 1 }])),
    seniority_up18: { seniorityUp: 18 }, seniority_up24_max48: { seniorityUp: 24, seniorityMax: 48 }, skill_cap6: { skillCap: 6 }, skill_cap8: { skillCap: 8 },
    title_ignore_level_words: { titleIgnoreLevel: 1 }, ...extra };
  const out: Record<string, Record<string, any>> = {};
  for (const name of Object.keys(PROFILES)) {
    const jobs: any[] = JSON.parse(readFileSync(`${dir}/${name}.jobs.json`, 'utf8')), ai: Record<string, number> = JSON.parse(readFileSync(`${dir}/${name}.ai-scores.json`, 'utf8'));
    const js = jobs.filter((j) => typeof ai[j.id] === 'number');
    out[name] = {};
    for (const [vn, delta] of Object.entries(variants)) {
      const k = knobsOf({ ...P0, ...delta } as Params);
      const e = js.map((j) => matchScore(PROFILES[name], { title: j.title, description: j.description, skills: jobSkills(j.structured_metadata), ...jobYears(j.structured_metadata), seniority: j.seniority }, null, k).match);
      const a = js.map((j) => ai[j.id]);
      out[name][vn] = { spearman: r3(spearman(e, a)), ndcg: r3(wNdcg(js.map((_, i) => ({ ai: a[i], w: 1, shown: e[i] })))), mean_abs_diff: r1(meanAbsDiff(e, a)),
        top10_overlap: topOverlap(js.map((j, i) => [j.id, e[i]] as const).sort((x, y) => y[1] - x[1]).map((x) => x[0]), js.map((j, i) => [j.id, a[i]] as const).sort((x, y) => y[1] - x[1]).map((x) => x[0]), 10) };
    }
  }
  console.log(JSON.stringify(out, null, 1));
}

const cmd = process.argv[2];
const main = async () => {
  if (cmd === 'synthetic') return synthetic(process.argv[3] ?? '.');
  if (!OUT || !USER_ID) throw new Error('set OUT and USER_ID');
  if (cmd === 'scan') await scan();
  else if (cmd === 'sample') await sample();
  else if (cmd === 'label') await label();
  else if (cmd === 'report') await report();
  else if (cmd === 'causes') await causes();
  else if (cmd === 'calibrate') await calibrate();
  else throw new Error('usage: scan|sample|label|report|calibrate');
};
if (/calib(rate-rank-all)?\.(m?[jt]s)$/.test(process.argv[1] ?? '')) main().then(() => process.exit(0), (e) => { console.error(e?.message ?? e); process.exit(1); });
