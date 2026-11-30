import { recordCron, noteCronError, setCronStage, withStage, isTimeout } from '../cronRuns';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { singleFlight } from './singleflight';
import { mark, timed } from '../timing';
import { inBackground, keepWarmStarted } from '../warm';
import { config } from '../config';
import { createHash } from 'node:crypto';
import { pool, bgPool } from '../db';
import { redis } from '../redis';
import { filtersFromParams, companyTierCond } from '../search/nlquery';
import { escapeLike, INDIA_PLACE_SQL_RE, locationPattern, secretEquals } from '../app';
import { countryProfile, ensureCountryRank, ensureRank, inScope, readRankState, statusBody, type RankState } from './rank-store';
import { evaluateJobs, geminiClient, payLpa, storeScores, type Job, type ModelClient } from './ai';
import { accountFor, entitlementsFor, type Account } from './credits';
import { aiPaused } from './caps';
import { diversify } from './diversify';
import { GROUP_KEY, JOB_FLAG_COLUMNS, withGroupInfo } from '../groups';
import { dedupeRows } from '../search/dedupe';
import { displayCompany } from '../companyName';
import { listingSignals } from './listing-signals';
import { jobSkills, jobYears, matchScore, skillParts, skillSpellings, type MatchResult } from './matchscore';
import { profileHash, runEmbedding, vectorReady } from './embed';
import { DEFAULT_MIN_SCORE, getProfile, type Profile } from './profile';
import { matchesUrl, matchPushText, pushToUser } from './push';
import { requireUser, SaasError } from './session';
import { pruneDocuments } from './storage';
import { sendInstantAlerts } from './telegram';

/**
 * Background matching: POST /v1/cron/match scores each paid user's new jobs
 * against their server-side profile (src/saas/profile.ts) with the prompt of
 * POST /v1/ai/evaluate; GET /v1/matches reads the stored scores. It never
 * touches the monthly AI allowances: each user gets MATCH_DAILY_PER_USER scored
 * jobs per UTC day, counted from user_job_scores itself, so a job only counts
 * once its score is stored.
 *
 * Two stages per user: stage1() ranks jobs without AI (retrieval on skills and
 * titles plus, with pgvector, embedding similarity, after hard filters,
 * ordered by the estimated match of matchscore.ts), then the LLM scores the
 * best few of them. GET /v1/matches/candidates shows stage 1 directly;
 * POST /v1/matches/estimate gives the same estimate for given job ids.
 *
 * Env (read here, like src/saas/ai.ts): MATCH_MAX_PER_USER (per run, default
 * 50), MATCH_DAILY_PER_USER (per UTC day, default 40), MATCH_STAGE1_K (jobs
 * stage 1 returns, default 200), MATCH_STAGE2_N (of those, how many the model
 * scores per run, default 30), MATCH_MAX_PER_COMPANY (places one employer may take in a stage 1 list, default none (1000)).
 * Free beta: MATCH_ALL_USERS=true serves every user with a profile, not only Pro: stage 1 for all, stage 2 limited to
 * MATCH_DAILY_FREE (default 15) scored jobs per UTC day for anyone not on Pro; Pro keeps MATCH_DAILY_PER_USER.
 * Paid users are matched first, so a spent AI budget or quota costs the free users their turn, not them.
 */
const envInt = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const maxPerUser = () => envInt('MATCH_MAX_PER_USER', 50);
const dailyPerUser = () => envInt('MATCH_DAILY_PER_USER', 40);
const matchAllUsers = () => process.env.MATCH_ALL_USERS === 'true';
const dailyFree = () => envInt('MATCH_DAILY_FREE', 15);
const stage1K = () => Math.min(envInt('MATCH_STAGE1_K', 200), 1000);
const stage2N = () => envInt('MATCH_STAGE2_N', 30);
export const maxPerCompany = () => Math.max(envInt('MATCH_MAX_PER_COMPANY', 1000), 1); // stage 1: one employer's places in a list (no practical cap; set it to limit)
const SCORE_RETENTION = '90 days';
const LOOKBACK = '3 days';
const BATCH = 20; // POST /v1/ai/evaluate's per-call maximum
const KEYWORD_POOL = 4000; // text search (f.q) ranks ts_rank_cd on this many newest matches (see keyword())
const VECTOR_FETCH = 1000; // vector retrieval candidate fetch limit (maximum ef_search)
const CONCURRENCY = 3;
const MATCH_LOCK = 727275; // migrate.ts holds 727274
const EMBED_LOCK = 727276;

/** The card fields GET /v1/jobs returns, for `jobs j`. */
export const JOB_ITEM_COLUMNS = `j.id, j.company, j.title, j.location, j.workplace_type, j.country_code, j.employment_type,
  COALESCE(j.apply_url, j.url) AS url, COALESCE(j.posted_at, j.created_at) AS posted_at, ${JOB_FLAG_COLUMNS('j.')}`;

/** What scoring and pay read from structured_metadata for the For you list (jobSkills, jobYears, payLpa). */
const LIST_META_KEYS = ['tech_stack', 'required_skills', 'rules', 'yoe_min', 'yoe_max', 'salary_min', 'salary_max', 'currency', 'salary_period'];

export const minScoreSql = (p: string) => `COALESCE((${p}.profile->>'min_score')::int, ${DEFAULT_MIN_SCORE})`;

/**
 * Runs `run` unless another call holding `key` is still running (then null).
 * The lock lives on its own connection, which is destroyed afterwards, so a
 * failed unlock can never hand a locked connection back to the pool.
 */
const MATCH_REDIS_LOCK = 'lock:cron:match';
const MATCH_LOCK_TTL_S = 3 * 3600;
/** The latest background /v1/cron/match run; tests await it. */
export let lastMatchRun: Promise<{ users: number; scored: number; skipped: number } | null | void> | undefined;

export async function withRunLock<T>(key: number, run: () => Promise<T>): Promise<T | null> {
  const client = await pool.connect();
  let got = false;
  try {
    got = (await client.query('SELECT pg_try_advisory_lock($1) AS got', [key])).rows[0].got;
    return got ? await run() : null;
  } finally {
    // Unlock first: destroying the connection frees the lock only once the server notices, so a run started right
    // after could answer 409.
    if (got) await client.query('SELECT pg_advisory_unlock($1)', [key]).catch(() => {});
    client.release(true);
  }
}

/** Cron routes: x-cron-token or a 404, like POST /v1/billing/reconcile. */
export function cronAuthorized(request: FastifyRequest, reply: FastifyReply): boolean {
  if (secretEquals(request.headers['x-cron-token'], config.cronToken)) return true;
  reply.code(404).send({ error: 'Not found.', code: 'not_found' });
  return false;
}

const patterns = (terms: string[]) => terms.map((t) => `%${escapeLike(t)}%`);

/**
 * Stage 1's hard filters on `jobs j`, shared by both retrieval paths: active and not flagged, no exclude in the title or
 * company, the work mode, and where the user would work (open_to, else preferred_cities and country). Experience range
 * is scored as a soft preference in matchScore rather than a hard retrieval band.
 */
export function hardFilters(p: Profile, next: (v: unknown) => string): string {
  let where = `j.status = 'active' AND j.is_flagged = false`;
  if (p.excludes.length) {
    const ex = next(patterns(p.excludes));
    where += ` AND NOT (j.title ILIKE ANY(${ex}::text[]) OR j.company ILIKE ANY(${ex}::text[]))`;
  }
  // work_mode: remote wants remote only; hybrid also takes remote; onsite also takes hybrid.
  if (p.work_mode === 'remote') where += ` AND j.workplace_type = 'remote'`;
  else if (p.work_mode === 'hybrid') where += ` AND j.workplace_type IN ('hybrid', 'remote')`;
  else if (p.work_mode === 'onsite') where += ` AND j.workplace_type IN ('onsite', 'hybrid')`;
  // preferred_cities: one of them as whole words in the location (as GET /v1/jobs?location=), or a remote job.
  if (p.open_to) {
    where += ` AND ${openToSql(p, next)}`;
  } else if (p.preferred_cities?.length) {
    where += ` AND (j.workplace_type = 'remote' OR j.cities && ${next(p.preferred_cities)}::text[] OR (j.cities IS NULL AND j.location ~* ANY(${next(p.preferred_cities.map(locationPattern))}::text[])))`;
  }
  if (p.open_to) {
    // open_to replaces the country rule.
  } else if (p.country === 'IN') {
    where += ` AND (j.country_code = 'IN' OR (j.country_code IS NULL AND j.location ~* ${next(INDIA_PLACE_SQL_RE)}))`;
  } else if (p.country) {
    where += ` AND j.country_code = ${next(p.country)}`;
  }
  return where;
}

/** A job's years: the jobs.yoe_min/yoe_max columns (0030) when either is set, else structured_metadata's. */
const columnYears = (min: number | null, max: number | null, meta: any) =>
  min != null || max != null ? { yoe_min: min ?? null, yoe_max: max ?? null } : jobYears(meta);
/** The display score: the AI's when it has scored the job, else the estimate. */
const shown = (c: { score: number | null; match: number }) => c.score ?? c.match;

export interface Candidate extends Job, MatchResult {
  similarity: number | null; score: number | null; verdict: string | null; item: Record<string, unknown>;
  gk: string; group_id: string | null;
}

/** GET /v1/matches/candidates' extra filters, all optional (validated by the route). */
export interface CandidateFilters {
  q?: string; company?: string; country?: string; workplace_type?: string; posted_within_days?: number;
  /** Also jobs the seeder hid (hidden_reason: staffing, scam, junk, ghost). */
  include_hidden?: boolean;
  /** Canonical city names (as GET /v1/jobs?cities=); a job matches any, by its `cities`, else its location text. */
  cities?: string[];
  yoe_min?: number; yoe_max?: number; seniority?: string[]; job_category?: string[]; company_type?: string[]; industry?: string[];
  /** `newest`: the stored ranked list by posting date instead of score (only the stored list; stage 1 ignores it). */
  sort?: 'newest' | 'ai';
  /** Only jobs with a stored AI review (the stored list only). */
  ai_only?: boolean;
}

/** The cities / experience / seniority conditions on `jobs j`, with the exact semantics of GET /v1/jobs (jobFilter in app.ts). */
export function extraFilterSql(f: CandidateFilters, next: (v: unknown) => string): string {
  let w = '';
  if (f.cities?.length) {
    w += ` AND (j.cities && ${next(f.cities)}::text[] OR (j.cities IS NULL AND j.location ~* ${next(`(${f.cities.map((c) => locationPattern(c)).join('|')})`)}))`;
  }
  if (f.yoe_min !== undefined || f.yoe_max !== undefined) {
    w += ` AND (j.yoe_min IS NULL OR j.yoe_min <= ${next(f.yoe_max ?? 1000)}) AND (j.yoe_max IS NULL OR j.yoe_max >= ${next(f.yoe_min ?? 0)})`;
  }
  const toList = (v: string | string[] | undefined): string[] => {
    if (!v) return [];
    if (Array.isArray(v)) return v;
    return v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  };
  const seniorities = toList(f.seniority);
  if (seniorities.length) w += ` AND j.seniority = ANY(${next(seniorities)}::text[])`;
  const categories = toList(f.job_category);
  if (categories.length) w += ` AND j.job_category = ANY(${next(categories)}::text[])`;
  const tierSql = companyTierCond('j.company', f.company_type?.length ? next(f.company_type) : '', f.industry?.length ? next(f.industry) : '');
  if (tierSql) w += ` AND ${tierSql}`;
  return w;
}

const KEYWORD_TERMS = 30; // profile skills stage 1's keyword path retrieves on (a profile may list 100)

/** websearch_to_tsquery text: a term's words are ANDed, terms are alternatives. Operators in user text are dropped. */
export function keywordQuery(terms: string[]): string {
  const clean = (t: string) => t.replace(/["'()|&!<>:*\\-]/g, ' ').replace(/\bor\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return [...new Set(terms.map(clean).filter(Boolean))].join(' or ');
}

/** The profile's embedding as pgvector text, when pgvector is set up and the embedding was made from the current profile. */
async function profileVector(userId: string, p: Profile): Promise<string | null> {
  if (!(await vectorReady())) return null;
  const { rows } = await pool.query('SELECT embedding::text, profile_hash FROM profile_embeddings WHERE user_id = $1', [userId]);
  return rows[0] && rows[0].profile_hash === profileHash(p) ? rows[0].embedding : null;
}

/** Cosine similarity of the profile vector to each of these jobs' embeddings (jobs without one are absent). */
export async function similarities(vec: string | null, ids: string[]): Promise<Map<string, number>> {
  if (!vec || !ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT job_id, 1 - (embedding <=> $1::vector) AS similarity FROM job_embeddings WHERE job_id = ANY($2::uuid[])`, [vec, ids]
  );
  return new Map(rows.map((r) => [r.job_id, Number(r.similarity)]));
}

/** Rows of `jobs j` (JOB_ITEM_COLUMNS, description, meta, score, verdict, similarity) -> Candidate, with the estimated match. */
function shape(p: Profile, rows: any[]): Candidate[] {
  return rows.map(({ description, meta, score, verdict, similarity, gk, group_id, seniority, col_yoe_min, col_yoe_max, ...item }) => {
    const signals = listingSignals({ ...item, structured_metadata: meta });
    return {
      gk, group_id, id: item.id, title: item.title, company: displayCompany(item.company), location: item.location ?? undefined, description, pay_lpa: payLpa(meta),
      similarity: similarity ?? null, score: score ?? null, verdict: verdict ?? null,
      item: { ...item, ...(signals.length > 0 ? { signals } : {}) },
      ...matchScore(p, { title: item.title, description, skills: jobSkills(meta), ...columnYears(col_yoe_min, col_yoe_max, meta), seniority }, similarity ?? null),
    };
  });
}

/**
 * Stage 1: the best `limit` jobs (after skipping `offset`) for this user, without any model call. Two retrievals over the
 * same filters (hardFilters plus `f`), run when they can, then merged by job id:
 *   - keyword: the profile's skills against jobs.skills plus its roles OR skills against the title (see keyword()), or
 *     with `f.q`, jobs.search_tsv ranked by ts_rank_cd; no date lookback.
 *   - vector: needs pgvector and an embedding made from the current profile (POST /v1/cron/embed); nearest first
 *     (HNSW with an iterative scan so the filters do not starve the index).
 * Each retrieval fetches min((offset + limit) * 4, 1000): copies and the per-company cap are dropped afterwards. The union is
 * scored with matchScore (the similarity included when the job has a vector), sorted by match then similarity, diversified.
 * mode is 'hybrid' when both ran, else 'vector' or 'keyword'. has_more: a further job exists past this page.
 * `unscored`: leave out jobs this user already has a score for (the NOT EXISTS, not a "since the last run" bound, is
 * what makes a re-run safe and lets jobs left over by a cap be picked up next time).
 */
async function bgQuery(sql: string, params: unknown[]) {
  const c = await bgPool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL statement_timeout = ${Math.floor(envInt('MATCH_BG_TIMEOUT_MS', 60_000))}`);
    const res = await c.query(sql, params);
    await c.query('COMMIT');
    return res;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function stage1(
  userId: string, p: Profile, opts: { limit: number; offset?: number; unscored: boolean; filters?: CandidateFilters; minScore?: number; belowMin?: number; background?: boolean }, log: FastifyBaseLogger
): Promise<{ mode: 'hybrid' | 'vector' | 'keyword'; jobs: Candidate[]; has_more: boolean; below_min: Candidate[]; hidden_below_min: number }> {
  const { limit, offset = 0, unscored, filters: f = {} } = opts;
  const params: unknown[] = [userId];
  const next = (v: unknown) => `$${params.push(v)}`;
  let where = hardFilters(p, next);
  // Unscored means no member of the group has a score either (one score covers every posting of a job).
  if (unscored) where += ` AND s.job_id IS NULL AND (j.group_id IS NULL OR j.group_id NOT IN (
      SELECT g.group_id FROM user_job_scores us JOIN jobs g ON g.id = us.job_id WHERE us.user_id = $1 AND g.group_id IS NOT NULL))`;
  if (f.company) where += ` AND j.company ILIKE ${next(`%${escapeLike(f.company)}%`)}`;
  if (f.country) where += ` AND j.country_code = ${next(f.country)}`;
  where += extraFilterSql(f, next);
  if (f.workplace_type) where += ` AND j.workplace_type = ${next(f.workplace_type)}`;
  if (!f.include_hidden) where += ` AND j.hidden_reason IS NULL`;
  if (f.posted_within_days) where += ` AND COALESCE(j.posted_at, j.created_at) >= now() - (INTERVAL '1 day' * ${next(f.posted_within_days)}::int)`;
  // Free text: a websearch query on search_tsv, or title/company ILIKE when it parses to nothing (only stop words, symbols).
  let search: string | null = null, searchClause = '';
  const q = f.q?.trim();
  if (q) {
    const { rows } = await pool.query(`SELECT numnode(websearch_to_tsquery('english', $1)) AS n`, [q]);
    if (rows[0].n > 0) { search = q; searchClause = ` AND j.search_tsv @@ websearch_to_tsquery('english', ${next(q)})`; where += searchClause; }
    else where += ` AND (j.title ILIKE ${next(`%${escapeLike(q)}%`)} OR j.company ILIKE $${params.length})`;
  }
  // The list (minScore set) never returns descriptions and scores on skills when a job has them: reading ~600 whole
  // descriptions and metadata blobs out of TOAST was most of For you's seconds on a small server. The cron still needs the text.
  const forList = opts.minScore !== undefined;
  const metaCol = forList
    ? `jsonb_build_object(${LIST_META_KEYS.map((k) => `'${k}', j.structured_metadata->'${k}'`).join(', ')})`
    : 'j.structured_metadata';
  const descCol = `left(coalesce(j.cleaned_description, j.raw_description, ''), 4000)`;
  const select = `SELECT ${JOB_ITEM_COLUMNS}, j.group_id, ${GROUP_KEY('j.')} AS gk, s.score, s.verdict, ${metaCol} AS meta,
      j.seniority, j.yoe_min AS col_yoe_min, j.yoe_max AS col_yoe_max,
      ${forList ? `CASE WHEN cardinality(j.skills) > 0 THEN '' ELSE ${descCol} END` : descCol} AS description`;
  const from = `FROM jobs j LEFT JOIN user_job_scores s ON s.user_id = $1 AND s.job_id = j.id`;
  const fetch = Math.min((offset + limit) * 4, 1000);

  const vec = await profileVector(userId, p);
  const parts = skillParts(p.skills).slice(0, KEYWORD_TERMS);
  const spellings = skillSpellings(parts);
  const titleQuery = keywordQuery([...p.target_roles, ...parts]);
  const hasKeyword = Boolean(search || spellings.length || titleQuery);

  const keyword = async (): Promise<any[]> => {
    if (!hasKeyword) return [];
    const kp = [...params];
    const nextK = (v: unknown) => `$${kp.push(v)}`;
    if (search) {
      // f.q is a real query, selective enough to rank its matches by ts_rank_cd: the KEYWORD_POOL newest, ids only, then
      // only the `fetch` winners read in full (0b74984: 3.8 s -> 0.96 s warm on prod).
      const t = `websearch_to_tsquery('english', ${nextK(search)})`;
      // A stemmed broad word matches most of the corpus (160k jobs for "accountant"): the newest KEYWORD_POOL whose TITLE
      // matches (GIN) first, the newest body matches only when those are fewer. Only the pooled ids are ranked.
      const titleWhere = where.replace(searchClause, searchClause.replace('j.search_tsv', "to_tsvector('english', coalesce(j.title, ''))"));
      const { rows } = await withStage('stage1.keyword_search', pool.query(
        `WITH tt AS (SELECT j.id ${from} WHERE ${titleWhere} ORDER BY j.created_at DESC LIMIT ${KEYWORD_POOL}),
         bb AS (SELECT j.id ${from} WHERE ${where} AND (SELECT count(*) FROM tt) < ${KEYWORD_POOL} ORDER BY j.created_at DESC LIMIT ${KEYWORD_POOL}),
         kw AS (SELECT j.id, ts_rank_cd(j.search_tsv, ${t}, 33) AS kw_rank FROM (SELECT id FROM tt UNION SELECT id FROM bb) c JOIN jobs j ON j.id = c.id),
         top AS (SELECT id, kw_rank FROM kw ORDER BY kw_rank DESC, id LIMIT ${nextK(fetch)})
         ${select} ${from} JOIN top ON top.id = j.id ORDER BY top.kw_rank DESC, j.id`, kp
      ));
      return rows;
    }
    // The profile's roles OR skills against search_tsv matched most of the corpus and read each row's whole-description
    // tsvector: 6.7 s on prod (198k jobs), past the 10 s timeout under load. Two cheap pools instead, merged by id:
    //   - skills: jobs.skills (GIN, 0030) overlapping the profile's spellings; of the KEYWORD_POOL newest, the `fetch` with
    //     the most skills in common.
    //   - title: the roles OR skills in the title alone (GIN on to_tsvector(title), 0031); the `fetch` newest. Covers jobs
    //     whose skills column is NULL.
    // Ids only; the winners are read in full afterwards.
    // ponytail: recency-bounded pools, an older strong match outside them is missed; widen KEYWORD_POOL if that shows.
    const sk = nextK(spellings);
    const overlap = `(SELECT count(*) FROM unnest(j.skills) x WHERE x = ANY(${sk}::text[]))`;
    const pools: string[] = [];
    if (spellings.length) {
      pools.push(`(WITH pool AS (SELECT j.id, j.skills, j.created_at ${from}
          WHERE ${where} AND j.skills && ${sk}::text[]
          ORDER BY j.created_at DESC LIMIT 500)
          SELECT p.id FROM pool p
          ORDER BY (SELECT count(*) FROM unnest(p.skills) x WHERE x = ANY(${sk}::text[])) DESC, p.created_at DESC
          LIMIT ${nextK(fetch)})`);
    }
    if (titleQuery) {
      pools.push(`(SELECT j.id ${from}
          WHERE ${where} AND to_tsvector('english', coalesce(j.title, '')) @@ websearch_to_tsquery('english', ${nextK(titleQuery)})
          ORDER BY j.created_at DESC LIMIT ${nextK(fetch)})`);
    }
    const poolsSql = `WITH top AS (${pools.join(' UNION ')})
       ${select} ${from} JOIN top ON top.id = j.id ORDER BY ${overlap} DESC, j.created_at DESC, j.id`;
    // Cron runs (alerts, match) have nobody waiting: they get MATCH_BG_TIMEOUT_MS (default 60 s) on the background pool
    // instead of the request pool's 10 s, which this query overran on every busy-DB run.
    const { rows } = await withStage('stage1.keyword_pools', opts.background ? bgQuery(poolsSql, kp) : pool.query(poolsSql, kp));
    return rows;
  };
  const vector = async (): Promise<any[] | null> => {
    if (!vec || search) return null; // a typed query is a literal filter: the keyword path answers it, the vector only scores its rows
    const vFetch = Math.min(Math.max(fetch, VECTOR_FETCH), 400);
    const vp = [...params, vec, vFetch];
    const qv = `$${vp.length - 1}`;
    // A transaction of its own for the SET LOCALs; any error (an old pgvector without iterative scans) leaves the keyword path alone.
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
      await client.query(`SET LOCAL hnsw.ef_search = ${Math.min(Math.max(vFetch, 200), 400)}`);
      const res = await client.query(
        `${select}, 1 - (e.embedding <=> ${qv}::vector) AS similarity
         ${from} JOIN job_embeddings e ON e.job_id = j.id
         WHERE ${where} ORDER BY e.embedding <=> ${qv}::vector LIMIT $${vp.length}`, vp
      );
      await client.query('COMMIT');
      return res.rows;
    } catch (err) {
      broken = true;
      log.warn({ err, userId }, 'Vector retrieval failed; using the keyword path');
      return null;
    } finally {
      client.release(broken);
    }
  };
  const [kRows, vRows] = await Promise.all([timed('keyword', keyword), timed('vector', vector)]);

  const byId = new Map<string, any>();
  for (const r of vRows ?? []) byId.set(r.id, r);
  const missing = kRows.filter((r) => !byId.has(r.id));
  const sims = vRows ? await similarities(vec, missing.map((r) => r.id)) : await similarities(vec, kRows.map((r) => r.id));
  for (const r of missing) byId.set(r.id, { ...r, similarity: sims.get(r.id) ?? null });
  // With minScore (the candidates list): ordered by the score the UI shows (shown()) and cut at the profile's minimum.
  // A group's stored score (any member's) counts as each member's here, so a scored job is not re-ranked by its estimate.
  // The cron (no minScore) keeps ordering by the estimate alone.
  const { minScore } = opts;
  let ranked = shape(p, [...byId.values()]);
  if (minScore !== undefined) {
    const gs = await groupScores(userId, [...new Set(ranked.filter((c) => c.score == null).map((c) => c.gk))]);
    for (const c of ranked) if (c.score == null) { const g = gs.get(c.gk); if (g) { c.score = g.score; c.verdict = g.verdict; } }
    ranked.sort((a, b) => shown(b) - shown(a) || b.match - a.match || (b.similarity ?? 0) - (a.similarity ?? 0));
  } else ranked.sort((a, b) => b.match - a.match || (b.similarity ?? 0) - (a.similarity ?? 0));
  // One place per group, the best-ranked member, before the cut and the per-company cap: a group never takes several slots.
  const seenGroups = new Set<string>();
  ranked = dedupeRows(ranked.filter((c) => !seenGroups.has(c.gk) && seenGroups.add(c.gk)));
  let below: Candidate[] = [];
  if (minScore !== undefined) {
    below = ranked.filter((c) => shown(c) < minScore);
    ranked = ranked.filter((c) => shown(c) >= minScore);
  }
  const page = diversify(ranked, offset + limit + 1, maxPerCompany());
  return {
    mode: vRows ? (hasKeyword ? 'hybrid' : 'vector') : 'keyword',
    jobs: page.slice(offset, offset + limit),
    has_more: page.length > offset + limit,
    below_min: offset === 0 ? below.slice(0, opts.belowMin ?? 0) : [],
    hidden_below_min: below.length,
  };
}

/** Stored AI scores by group key: a score on any member of a group is the group's (the newest wins). Keyed by job id in user_job_scores. */
export async function groupScores(userId: string, gks: string[]): Promise<Map<string, { score: number; verdict: string | null }>> {
  if (!gks.length) return new Map();
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (gk) gk, us.score, us.verdict
     FROM user_job_scores us JOIN jobs j ON j.id = us.job_id, LATERAL (SELECT ${GROUP_KEY('j.')} AS gk) k
     WHERE us.user_id = $1 AND gk = ANY($2::text[])
     ORDER BY gk, us.scored_at DESC`, [userId, gks]
  );
  return new Map(rows.map((r) => [r.gk, { score: r.score, verdict: r.verdict }]));
}

/**
 * The estimate for given job ids (POST /v1/matches/estimate and the Jobs list's match ordering). `score` is the AI score
 * (the job's own, else its group's); a job with no embedding gets the heuristic only, without the similarity bonus.
 */
export async function estimateJobs(userId: string, profile: Profile, jobIds: string[]): Promise<Record<string, MatchResult & { score: number | null; verdict: string | null }>> {
  // The jobs and the similarities are independent (ids that do not exist simply have no embedding): one round trip, not two.
  const [{ rows }, sims] = await Promise.all([
    pool.query(
      `SELECT j.id, ${GROUP_KEY('j.')} AS gk, j.title, j.structured_metadata AS meta, j.seniority, j.yoe_min AS col_yoe_min, j.yoe_max AS col_yoe_max, s.score, s.verdict,
         left(coalesce(j.cleaned_description, j.raw_description, ''), 4000) AS description
       FROM jobs j LEFT JOIN user_job_scores s ON s.user_id = $1 AND s.job_id = j.id WHERE j.id = ANY($2::uuid[])`,
      [userId, jobIds]
    ),
    profileVector(userId, profile).then((vec) => similarities(vec, jobIds)),
  ]);
  const gs = await groupScores(userId, [...new Set(rows.map((r) => r.gk))]);
  const estimates: Record<string, any> = {};
  for (const r of rows) {
    const m = matchScore(profile, { title: r.title, description: r.description, skills: jobSkills(r.meta), ...columnYears(r.col_yoe_min, r.col_yoe_max, r.meta), seniority: r.seniority }, sims.get(r.id) ?? null);
    estimates[r.id] = { ...m, score: r.score ?? gs.get(r.gk)?.score ?? null, verdict: r.verdict ?? gs.get(r.gk)?.verdict ?? null };
  }
  return estimates;
}

/** Rows (with `id`) ordered by the score the UI shows (AI score, else estimate) descending; ties keep their incoming (recency) order. */
export async function rankByShownScore<T extends { id: string }>(userId: string, profile: Profile, rows: T[]): Promise<T[]> {
  if (rows.length < 2) return rows;
  const est = await estimateJobs(userId, profile, rows.map((r) => r.id));
  const s = (r: T) => (est[r.id] ? shown(est[r.id]) : -1);
  return rows.map((r, i) => [r, i] as const).sort((a, b) => s(b[0]) - s(a[0]) || a[1] - b[1]).map(([r]) => r);
}

/** A stage 1 page for the response: group_size and group_locations on each card (stage1 with minScore already set the group's score). */
async function decorate(userId: string, p: Profile, jobs: Candidate[]): Promise<Candidate[]> {
  const withInfo = await withGroupInfo(
    jobs.map((c) => ({ ...c.item, group_id: c.group_id })) as { group_id: string | null; location?: string | null }[],
    { locRe: p.preferred_cities?.length ? p.preferred_cities.map((c) => `(?:${locationPattern(c)})`).join('|') : null, countries: p.country ? [p.country] : null },
    pool, // the user's own page: stays on the primary
  );
  return jobs.map((c, i) => ({ ...c, item: withInfo[i] as Record<string, unknown> }));
}

/** Remote regions (structured_metadata.remote_region, set by the seeder) each `open_to.remote` setting accepts. */
const REMOTE_REGIONS: Record<string, string[]> = { india: [], apac: ['APAC'] };

/**
 * profile.open_to as one condition on `jobs j`: a job in India (preferred_cities, when set, narrow these to those
 * cities), a remote job open to the user's region, or a non-remote job in a country they would relocate to.
 * A remote job with neither a country nor a remote_region is open to anyone.
 */
export function openToSql(p: Profile, next: (v: unknown) => string): string {
  const o = p.open_to!;
  const ors: string[] = [];
  if (o.india) {
    const inIndia = `(j.country_code = 'IN' OR (j.country_code IS NULL AND j.location ~* ${next(INDIA_PLACE_SQL_RE)}))`;
    ors.push(p.preferred_cities?.length
      ? `(${inIndia} AND (j.workplace_type = 'remote' OR j.cities && ${next(p.preferred_cities)}::text[] OR (j.cities IS NULL AND j.location ~* ANY(${next(p.preferred_cities.map(locationPattern))}::text[]))))`
      : inIndia);
  }
  if (o.remote === 'worldwide') {
    ors.push(`j.workplace_type = 'remote'`);
  } else if (o.remote !== 'none') {
    ors.push(`(j.workplace_type = 'remote' AND (j.country_code = 'IN' OR (j.country_code IS NULL AND
      (j.structured_metadata->>'remote_region' IS NULL OR j.structured_metadata->>'remote_region' = ANY(${next(REMOTE_REGIONS[o.remote])}::text[])))))`);
  }
  if (o.relocate_countries.length) {
    ors.push(`(j.workplace_type IS DISTINCT FROM 'remote' AND j.country_code = ANY(${next(o.relocate_countries)}::text[]))`);
  }
  return ors.length ? `(${ors.join(' OR ')})` : 'false';
}

/** Jobs the cron scored for this user since UTC midnight: their background allowance used today. */
async function scoredToday(userId: string): Promise<number> {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM user_job_scores
     WHERE user_id = $1 AND source = 'match' AND scored_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    [userId]
  );
  return rows[0].n;
}

type Alert = { userId: string; jobIds: string[] };

/**
 * Scores one user's new jobs; returns how many were stored, and sends one push listing the new ones at or above
 * min_score when the user turned push on. Pro users with instant Telegram alerts on (the default) get their fresh job ids on `alerts`.
 */
async function matchUser(
  model: ModelClient, userId: string, account: Account, profile: Profile, log: FastifyBaseLogger, alerts: Alert[]
): Promise<number> {
  const pro = entitlementsFor(account.plan).includes('ai_evaluate');
  if (!pro && !matchAllUsers()) return 0;
  // Stage 2 scores the best stage2N() of stage 1's stage1K(), within the run and daily allowances.
  const budget = Math.min(maxPerUser(), stage2N(), (pro ? dailyPerUser() : dailyFree()) - (await scoredToday(userId)));
  if (budget <= 0) return 0;
  const jobs: Job[] = (await stage1(userId, profile, { limit: stage1K(), unscored: true, background: true }, log)).jobs.slice(0, budget)
    .map(({ id, title, company, location, description, pay_lpa }) => ({ id, title, company, location, description, pay_lpa }));
  // The model sees what describes the candidate: not the digest, push and location settings, and of pay only the
  // expected CTC, which the rubric compares with a posting's stated pay (evaluatePrompt drops the current CTC).
  const {
    min_score: _m, digest_enabled: _d, digest_frequency: _f, digest_weekday: _w, push_enabled: _p, telegram_instant: _t, open_to: _o, ...candidate
  } = profile;
  const stored: { job_id: string; score: number }[] = [];
  for (let i = 0; i < jobs.length; i += BATCH) {
    // The cron is never a paid manual action: it stops once the global AI budget is spent.
    if (await aiPaused(false, log)) break;
    // Unbilled: the allowance above is counted from stored scores, so a failed store costs the user nothing.
    const out = await evaluateJobs(model, { userId, account }, candidate, jobs.slice(i, i + BATCH), log, false);
    if (!out.ok) break; // the model is down: the rest waits for the next run
    stored.push(...(await storeScores(userId, out.parsed, 'match')));
  }
  const minScore = profile.min_score ?? DEFAULT_MIN_SCORE;
  const byId = new Map(jobs.map((j) => [j.id.toLowerCase(), j]));
  const fresh = stored.filter((s) => s.score >= minScore)
    .map((s) => ({ job_id: s.job_id, company: byId.get(s.job_id)?.company ?? '', title: byId.get(s.job_id)?.title ?? '', score: s.score }));
  if (fresh.length) {
    const text = matchPushText(fresh, minScore);
    if (profile.push_enabled) await pushToUser(userId, text, matchesUrl(), log);
    // Free accounts (MATCH_ALL_USERS beta) never get Telegram alerts: linking is Pro-only, and so is this.
    if (account.plan === 'pro' && profile.telegram_instant !== false) alerts.push({ userId, jobIds: fresh.map((f) => f.job_id) });
  }
  return stored.length;
}

/**
 * Drops the cron's scores past SCORE_RETENTION (ones the user asked for stay until the job goes). The keyword path only looks back days; the vector path has no lookback, so a job
 * still open after SCORE_RETENTION is scored once more.
 */
async function pruneScores(log: FastifyBaseLogger): Promise<void> {
  const { rowCount } = await pool.query(`DELETE FROM user_job_scores WHERE source = 'match' AND scored_at < now() - INTERVAL '${SCORE_RETENTION}'`);
  if (rowCount) log.info({ pruned: rowCount }, 'Old match scores pruned');
}

/** One pass over every paid user with a profile (every user with MATCH_ALL_USERS), CONCURRENCY users at a time. */
export async function runMatching(model: ModelClient, log: FastifyBaseLogger) {
  setCronStage('match.select_users');
  const { rows } = await pool.query(
    `SELECT p.user_id, p.profile FROM user_profiles p JOIN users u ON u.id = p.user_id
     WHERE u.deleted_at IS NULL
       AND (${matchAllUsers() ? 'true' : 'false'} OR EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = p.user_id AND s.status <> 'created'))
     ORDER BY EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = p.user_id AND s.status <> 'created') DESC, p.updated_at`
  );
  let users = 0, scored = 0, skipped = 0;
  const alerts: Alert[] = [];
  const queue = [...rows];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      try {
        // Free or lapsed accounts are not counted at all: background matching is Pro-only (or MATCH_ALL_USERS).
        const account = await accountFor(row.user_id);
        if (account.plan !== 'pro' && !matchAllUsers()) continue;
        users++;
        setCronStage('match.user'); // ponytail: shared by the concurrent users, so it names the stage, not the user
        const n = await matchUser(model, row.user_id, account, row.profile, log, alerts);
        scored += n;
        // The scores just stored busted this user's cached list; compute the default view now so their next visit is instant.
        if (n > 0) await candidatesBody(row.user_id, row.profile, { limit: 50, offset: 0, filters: {} }, log).catch(() => undefined);
        if (n === 0) skipped++;
      } catch (err) {
        skipped++;
        noteCronError(err);
        log.error({ err, userId: row.user_id }, 'Matching failed for a user');
      }
    }
  }));
  if (users) log.info({ users, scored, skipped }, 'Matching run finished');
  // After the run, one at a time: Telegram's rate limit is global, and the three workers above would share it.
  await sendInstantAlerts(alerts, log).catch((err) => log.warn({ err }, 'Telegram alerts failed'));
  await pruneScores(log).catch((err) => log.warn({ err }, 'Pruning old match scores failed'));
  await pruneDocuments(log).catch((err) => log.warn({ err }, 'Pruning old documents failed'));
  return { users, scored, skipped };
}

// ---------------------------------------------------------------- the candidates list, cached
const CANDIDATES_TTL_S = 15 * 60;
const CANDIDATES_KEEP_S = 12 * 60 * 60; // past the TTL, up to this: served at once while a background job recomputes it (an hour left most first visits of the day cold, about 3 s on prod)
/**
 * How far under the profile's min_score a Rank all list still reaches for jobs that only have the estimate (an AI score under the
 * bar still hides the job). Measured on a real profile (scripts/calibrate-rank-all.ts): a gate of
 * 70 hid most of the jobs the AI rates 80+; 60 lists about 2.7x as many Pro jobs (the AI rates about 3 in 5 of the extra ones 70+, from a small sample).
 * They sort after the jobs that clear the bar (same score order), so the top of the list does not change.
 */
export const RANK_ALL_MARGIN = 10;
/** The estimate's bar for a Rank all build: min_score less the margin, never below 0. */
export const rankAllBar = (minScore: number, margin = RANK_ALL_MARGIN) => Math.max(minScore - margin, 0);

// Freshness weighting for the default 'Best match' order only (never the shown score, 'newest' or 'ai'): up to +FRESH_BOOST
// points at age 0 fading linearly to 0 at FRESH_DAYS, nothing between, then 1 point lost per STALE_PER_POINT days past
// STALE_AFTER_DAYS (21 days, 4 days per point), capped at STALE_MAX (12, reached at 69 days). Computed in ORDER BY from the posted date, so it ages by itself with no rebuild.
export const FRESH_BOOST = 5, FRESH_DAYS = 7, STALE_AFTER_DAYS = 21, STALE_PER_POINT = 4, STALE_MAX = 12;
export const freshnessAdj = (ageDays: number) => {
  const a = Math.max(ageDays, 0);
  return a < FRESH_DAYS ? FRESH_BOOST * (1 - a / FRESH_DAYS) : a > STALE_AFTER_DAYS ? -Math.min(STALE_MAX, (a - STALE_AFTER_DAYS) / STALE_PER_POINT) : 0;
};
/** The same formula in SQL, over a timestamp expression. */
export const freshnessSql = (posted: string) => {
  const age = `GREATEST(EXTRACT(EPOCH FROM now() - ${posted}) / 86400.0, 0)`;
  return `CASE WHEN ${age} < ${FRESH_DAYS} THEN ${FRESH_BOOST} * (1 - ${age} / ${FRESH_DAYS}.0)
              WHEN ${age} > ${STALE_AFTER_DAYS} THEN -LEAST(${STALE_MAX}, (${age} - ${STALE_AFTER_DAYS}) / ${STALE_PER_POINT}.0) ELSE 0 END`;
};

// Company-type boost for the default 'Best match' order only (like freshness, never the shown score): product companies first,
// then MNCs, then service firms; startups, other and unclassified get 0. Read from company_tier at query time, no rebuild.
export const TIER_BOOST = { product: 3, mnc: 2, service: 1 } as const;
export const tierSql = (company: string) =>
  `COALESCE((SELECT CASE t.tier WHEN 'product' THEN ${TIER_BOOST.product} WHEN 'mnc' THEN ${TIER_BOOST.mnc} WHEN 'service' THEN ${TIER_BOOST.service} ELSE 0 END FROM company_tier t WHERE t.company_key = lower(btrim(${company}))), 0)`;

/** Part of the cache key: bump when the body's order or shape changes, so lists cached by an older build are not served. v2: ordered by the shown score, cut at min_score. */
const CANDIDATES_VERSION = 9; // 9: score curve knee 70, ceiling 85 (8: steeper stale penalty (7: company-type boost in the Best match order (6: experience-fit penalty, scores spread below 100, duplicates collapsed, company display names (5: Best match order weighted by posting age (4: total in the stored list's body (3: group fields, seeder flags, hidden jobs left out))))))
// Concurrent identical requests in this process share one computation (single-flight); settled entries are deleted, so errors are never cached.
const candidatesInflight = new Map<string, Promise<unknown>>();
export const candVersionKey = (userId: string) => `cand:ver:${userId}`;

// Shared by the feed (query string) and rank-all (JSON body) so both hash to the same snapshot key.
export function parseCandidateFilters(raw: Record<string, unknown>): CandidateFilters {
  const q = Object.fromEntries(Object.entries(raw ?? {}).map(([k, v]) => [k, v == null ? undefined : String(v)])) as Record<string, string | undefined>;
  const filters: CandidateFilters = {};
  if (q.q?.trim()) filters.q = q.q.trim().slice(0, 200);
  if (q.company?.trim()) filters.company = q.company.trim().slice(0, 100);
  if (q.country) {
    if (!/^[A-Za-z]{2}$/.test(q.country)) throw new SaasError(400, 'invalid_input', '`country` must be a two-letter code.');
    filters.country = q.country.toUpperCase();
  }
  if (q.workplace_type) {
    if (!['onsite', 'hybrid', 'remote'].includes(q.workplace_type)) throw new SaasError(400, 'invalid_input', '`workplace_type` must be onsite, hybrid or remote.');
    filters.workplace_type = q.workplace_type;
  }
  if (q.posted_within_days) {
    const d = parseInt(q.posted_within_days, 10);
    if (!(d >= 1) || d > 3650) throw new SaasError(400, 'invalid_input', '`posted_within_days` must be a positive integer.');
    filters.posted_within_days = d;
  }
  // cities/seniority/job_category may be an array (JSON body) or comma-separated (query string); same parser as GET /v1/jobs.
  const rawCities = (raw as Record<string, unknown>)?.cities;
  const rawSeniority = (raw as Record<string, unknown>)?.seniority;
  const rawJobCategory = (raw as Record<string, unknown>)?.job_category;
  const x = filtersFromParams({
    ...q,
    cities: Array.isArray(rawCities) ? rawCities.join(',') : q.cities,
    seniority: Array.isArray(rawSeniority) ? rawSeniority.join(',') : q.seniority,
    job_category: Array.isArray(rawJobCategory) ? rawJobCategory.join(',') : q.job_category,
    company_type: q.company_type,
    industry: q.industry,
  });
  if (x.cities) filters.cities = x.cities;
  if (x.seniority) filters.seniority = Array.isArray(x.seniority) ? x.seniority : [x.seniority];
  if (Array.isArray(x.company_type)) filters.company_type = x.company_type;
  if (x.industry) filters.industry = x.industry;
  if (x.job_category) filters.job_category = Array.isArray(x.job_category) ? x.job_category : [x.job_category];
  for (const k of ['yoe_min', 'yoe_max'] as const) if (x[k] !== undefined) (filters as any)[k] = x[k];
  if (q.sort === 'newest' || q.sort === 'ai') filters.sort = q.sort;
  // evaluated=1 is the same filter under the name the UI uses ("AI reviewed"): only jobs with a stored AI score.
  if (q.ai_only === '1' || q.evaluated === '1') filters.ai_only = true;
  if (q.include_hidden === '1' || q.include_hidden === 'true') filters.include_hidden = true;
  return filters;
}

export type CandidateRankItem = {
  id: string;
  gk: string;
  company: string;
  similarity: number | null;
  match: number;
  score: number | null;
  shownScore: number;
  posted_at: number;
};

export function compareCandidates(a: CandidateRankItem, b: CandidateRankItem): number {
  return (
    b.shownScore - a.shownScore ||
    b.match - a.match ||
    (b.similarity ?? 0) - (a.similarity ?? 0) ||
    b.posted_at - a.posted_at ||
    a.id.localeCompare(b.id)
  );
}

const SYNONYMS: [RegExp, string][] = [
  [/\bmachine learning\b/g, 'ml'], [/\bartificial intelligence\b/g, 'ai'], [/\bsite reliability\b/g, 'sre'],
  [/\bsoftware engineers?\b/g, 'swe'], [/\bdevelopers?\b/g, 'dev'], [/\bmanagers?\b/g, 'mgr'],
];
const PRUNE_STOP_WORDS = new Set(['a', 'an', 'and', 'at', 'for', 'in', 'of', 'on', 'the', 'to', 'with', 'or', '-', '&']);

const titleWordsExtract = (s: string) => {
  let t = s.toLowerCase();
  for (const [re, to] of SYNONYMS) t = t.replace(re, to);
  return t.split(/[^a-z0-9+#.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w && !PRUNE_STOP_WORDS.has(w));
};

/**
 * Derives an upper bound on matchScore for jobs that cannot reach min_score.
 * W_SKILLS = 0.5, W_TITLE = 0.3, W_EXPERIENCE = 0.2, SIM_BONUS = 10.
 * A job with 0 skill match and 0 title match has:
 *   base <= 100 * (0.2 * 1.0) / 1.0 = 20 (or 0 when exp is null).
 *   match <= round(20 + 10) = 30.
 * If min_score > 30, jobs with neither skill overlap nor title words cannot reach min_score.
 * Returns pruned = false if min_score <= 30 or profile lacks skills/roles, skipping pruning.
 */
export function exactPruneCondition(
  profile: Profile,
  next: (v: unknown) => string
): { whereClause: string; pruned: boolean; reason?: string } {
  const minScore = rankAllBar(profile.min_score ?? DEFAULT_MIN_SCORE); // the Rank all bar, margin included: prune nothing the list may keep
  const parts = skillParts(profile.skills ?? []).slice(0, 40);
  const roles = profile.target_roles ?? [];

  if (!parts.length && !roles.length) {
    return { whereClause: '', pruned: false, reason: 'profile has no skills or target roles' };
  }

  const maxPossibleWithoutMatch = 30;
  if (minScore <= maxPossibleWithoutMatch) {
    return {
      whereClause: '',
      pruned: false,
      reason: `Rank all bar (${minScore}) <= max possible without skill/role match (${maxPossibleWithoutMatch})`,
    };
  }

  // 1. Skill spellings + word parts of multi-word skills
  const spellings = skillSpellings(parts);
  const skillTerms = new Set<string>(spellings.map((s) => s.toLowerCase()));
  for (const s of parts) {
    const ws = s.toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length > 2 && !PRUNE_STOP_WORDS.has(w));
    for (const w of ws) skillTerms.add(w);
  }
  const skillsArray = Array.from(skillTerms);

  // 2. Title query terms: words from target roles AND skills
  const titleWords = new Set<string>();
  for (const r of roles) {
    for (const w of titleWordsExtract(r)) titleWords.add(w);
    for (const w of r.toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length > 2 && !PRUNE_STOP_WORDS.has(w))) {
      titleWords.add(w);
    }
  }
  for (const s of parts) {
    for (const w of s.toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length > 2 && !PRUNE_STOP_WORDS.has(w))) {
      titleWords.add(w);
    }
  }

  const clean = (t: string) => t.replace(/["'()|&!<>:*\\-]/g, ' ').replace(/\bor\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const titleQuery = Array.from(titleWords).map(clean).filter(Boolean).join(' | ');

  // Jobs without a skills list are scored from their text (matchScore's fallback), so they are never pruned.
  // ponytail: a job naming only a longer skill form ("aws lambda" for "aws") counts in matchScore by containment but not here;
  // it is pruned unless its title matches. Widen if recall on such jobs matters.
  const clauses: string[] = ['s.score IS NOT NULL', 'cardinality(coalesce(j.skills, \'{}\')) = 0'];
  if (skillsArray.length) {
    clauses.push(`j.skills && ${next(skillsArray)}::text[]`);
  }
  if (titleQuery) {
    clauses.push(`to_tsvector('english', coalesce(j.title, '')) @@ to_tsquery('english', ${next(titleQuery)})`);
  }

  return {
    whereClause: `(${clauses.join(' OR ')})`,
    pruned: true,
  };
}

interface CandShortCacheEntry {
  expires: number;
  data: any;
}
const candShortCache = new Map<string, CandShortCacheEntry>();
const CAND_SHORT_CACHE_TTL_MS = 60_000;
/** Tests that change jobs, scores or the profile between two reads of the same list drop the in-process copy. */
export const clearCandidatesMemoryCache = () => candShortCache.clear();
/**
 * One page of the stored Rank all list: user_rank_scores (this version) joined to jobs under the request's filters, plus
 * the jobs the AI scored that the store does not hold. Read gate as the old build: an AI score needs min_score, an estimate
 * needs min_score less RANK_ALL_MARGIN; the AI score replaces the estimate; best per group (copies of a job), no per-company
 * cap; ordered by the shown score, then the stored estimate, similarity, posting date, id (compareCandidates' order).
 * Returns the page's job ids and their stored similarity (limit + 1 rows are read to know has_more).
 */
export async function rankedPage(
  userId: string, p: Profile, f: CandidateFilters, offset: number, limit: number, version: number
): Promise<{ ids: string[]; sims: Map<string, number>; has_more: boolean; total: number | null }> {
  const minScore = p.min_score ?? DEFAULT_MIN_SCORE;
  const params: unknown[] = [userId];
  const next = (v: unknown) => `$${params.push(v)}`;
  const ver = next(version), min = next(minScore), bar = next(rankAllBar(minScore));
  let where = hardFilters(p, next);
  if (f.company) where += ` AND j.company ILIKE ${next(`%${escapeLike(f.company)}%`)}`;
  if (f.country) where += ` AND j.country_code = ${next(f.country)}`;
  where += extraFilterSql(f, next);
  if (f.workplace_type) where += ` AND j.workplace_type = ${next(f.workplace_type)}`;
  if (!f.include_hidden) where += ` AND j.hidden_reason IS NULL`;
  if (f.posted_within_days) where += ` AND COALESCE(j.posted_at, j.created_at) >= now() - (INTERVAL '1 day' * ${next(f.posted_within_days)}::int)`;
  const q = f.q?.trim();
  if (q) {
    const { rows } = await pool.query(`SELECT numnode(websearch_to_tsquery('english', $1)) AS n`, [q]);
    if (rows[0].n > 0) where += ` AND j.search_tsv @@ websearch_to_tsquery('english', ${next(q)})`;
    else where += ` AND (j.title ILIKE ${next(`%${escapeLike(q)}%`)} OR j.company ILIKE $${params.length})`;
  }
  const cols = `j.id, ${GROUP_KEY('j.')} AS gk, COALESCE(j.posted_at, j.created_at) AS posted, ${tierSql('j.company')} AS tier`;
  const { rows } = await pool.query(
    `WITH c AS (
       SELECT ${cols}, r.base, r.score AS est, r.sim, s.score AS ai,
              CASE WHEN s.score IS NOT NULL THEN (CASE WHEN s.score >= ${min} AND s.score > 0 THEN s.score END)
                   WHEN r.base >= ${bar} AND r.score > 0 THEN r.score END AS shown
       FROM user_rank_scores r JOIN jobs j ON j.id = r.job_id
       LEFT JOIN user_job_scores s ON s.user_id = $1 AND s.job_id = j.id
       WHERE r.user_id = $1 AND r.version = ${ver} AND ${where}
       UNION ALL
       SELECT ${cols}, NULL, NULL, NULL, s.score, CASE WHEN s.score >= ${min} AND s.score > 0 THEN s.score END
       FROM user_job_scores s JOIN jobs j ON j.id = s.job_id
       WHERE s.user_id = $1 AND ${where}
         AND NOT EXISTS (SELECT 1 FROM user_rank_scores r WHERE r.user_id = $1 AND r.version = ${ver} AND r.job_id = j.id)
     ), best AS (
       SELECT DISTINCT ON (gk) * FROM c WHERE shown IS NOT NULL${f.ai_only ? ' AND ai IS NOT NULL' : ''}
       ORDER BY gk, shown DESC, est DESC NULLS LAST, sim DESC NULLS LAST, posted DESC, id
     )
     SELECT id, sim, count(*) OVER ()::int AS n FROM best ORDER BY ${f.sort === 'newest' ? 'posted DESC, shown DESC,' : f.sort === 'ai' ? 'ai DESC NULLS LAST, shown DESC,' : `shown + ${freshnessSql('posted')} + tier DESC, shown DESC,`} est DESC NULLS LAST, sim DESC NULLS LAST, posted DESC, id
     OFFSET ${next(offset)} LIMIT ${next(limit + 1)}`, params
  );
  const page = rows.slice(0, limit);
  return { ids: page.map((r) => r.id), sims: new Map(page.filter((r) => r.sim != null).map((r) => [r.id, Number(r.sim)])), has_more: rows.length > limit, total: rows.length ? rows[0].n : offset === 0 ? 0 : null };
}

async function storedCount(userId: string, st: RankState): Promise<number | null> {
  if (st.version <= 0) return null;
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM user_rank_scores WHERE user_id = $1 AND version = $2', [userId, st.version]);
  return rows[0].n;
}

type CandOpts = { limit: number; offset: number; filters: CandidateFilters; belowMin?: number };
/**
 * The body of GET /v1/matches/candidates: the stored Rank all list once this user's scores are built (instant), stage 1's
 * retrieval until then. `rank` is the build status (same fields as GET /v1/matches/rank-all/status) and is never cached.
 */
export async function candidatesBody(userId: string, profile: Profile | null, opts: CandOpts, log: FastifyBaseLogger) {
  if (!profile) return { mode: 'keyword' as const, has_more: false, min_score: DEFAULT_MIN_SCORE, hidden_below_min: 0, candidates: [] };
  const st = await ensureRank(userId, profile).catch(() => readRankState(pool, userId).catch(() => null)); // queues the first build / a rebuild after a profile change
  // A country outside the profile's own scope: ranked on demand (its own stored rows), the profile's list meanwhile.
  const cc = opts.filters.country;
  const extra = st && st.version > 0 && cc && !inScope(profile, cc) ? await ensureCountryRank(userId, profile, cc, (await accountFor(userId)).plan === 'pro').catch(() => null) : null;
  const body = extra?.version
    ? await candidatesCached(userId, countryProfile(profile, cc!), opts, log, extra.version)
    : await candidatesCached(userId, profile, opts, log, st?.version ?? 0);
  return { ...body, rank: { ...statusBody(st), ...(extra ? { country: extra } : {}) } };
}

async function candidatesCached(userId: string, profile: Profile, opts: CandOpts, log: FastifyBaseLogger, rv: number) {
  // The version (bumped by a stored score, a profile save or a rank build, in any process) and the profile are part of both keys:
  // without them the memory copy kept serving the list from before a new score for up to its TTL.
  const ver = (await redis.get(candVersionKey(userId)).catch(() => null)) ?? '0';
  const hash = createHash('sha256').update(JSON.stringify([CANDIDATES_VERSION, rv, opts, profile])).digest('hex').slice(0, 32);
  const shortKey = `${userId}:${ver}:${hash}`;
  const memHit = candShortCache.get(shortKey);
  if (memHit && Date.now() < memHit.expires) {
    return memHit.data;
  }
  const key = `cand:${userId}:${ver}:${hash}`;
  const cached = await redis.pipeline().get(key).ttl(key).exec().catch(() => null);
  const hit = cached?.[0]?.[1] as string | null | undefined;
  const compute = () => singleFlight(candidatesInflight, key, () => timed('candidates_compute', async () => {
    const minScore = profile.min_score ?? DEFAULT_MIN_SCORE;

    // Stored scores (user_rank_scores) once a version is built: Rank all is a read, no scan. Until then, stage 1 below.
    // The below-minimum tail needs stage 1's counts; the stored list only holds the shown list.
    if (rv !== 0 && !opts.belowMin) {
      try {
        const { ids: pageIds, sims, has_more, total } = await rankedPage(userId, profile, opts.filters, opts.offset, opts.limit, rv);
        const body = { mode: 'exact' as const, has_more, total, min_score: minScore, hidden_below_min: 0, candidates: [] as any[] };
        if (pageIds.length > 0) {
          const descCol = `left(coalesce(j.cleaned_description, j.raw_description, ''), 4000)`;
          const metaCol = `jsonb_build_object(${LIST_META_KEYS.map((k) => `'${k}', j.structured_metadata->'${k}'`).join(', ')})`;
          const { rows } = await pool.query(
            `SELECT ${JOB_ITEM_COLUMNS}, j.group_id, ${GROUP_KEY('j.')} AS gk, s.score, s.verdict, ${metaCol} AS meta,
                    j.seniority, j.yoe_min AS col_yoe_min, j.yoe_max AS col_yoe_max,
                    CASE WHEN cardinality(j.skills) > 0 THEN '' ELSE ${descCol} END AS description
             FROM jobs j
             LEFT JOIN user_job_scores s ON s.user_id = $1 AND s.job_id = j.id
             WHERE j.id = ANY($2::uuid[])`,
            [userId, pageIds]
          );
          const byId = new Map(rows.map((r) => [r.id, { ...r, similarity: sims.get(r.id) ?? null }]));
          let jobs = dedupeRows(shape(profile, pageIds.map((id) => byId.get(id)).filter(Boolean)));
          jobs = await decorate(userId, profile, jobs);
          body.candidates = jobs.map((c) => ({
            job: c.item, similarity: c.similarity, score: c.score, verdict: c.verdict, match: c.match, match_label: c.match_label,
            skills_have: c.skills_have, skills_missing: c.skills_missing, skills_matched: c.skills_matched, skills_total: c.skills_total,
          }));
        }
        await redis.set(key, JSON.stringify(body), 'EX', CANDIDATES_KEEP_S).catch(() => undefined);
        return body;
      } catch (err) {
        log.warn({ userId, err: (err as Error)?.message }, 'Failed to serve candidates from stored scores; falling back to stage1');
      }
    }

    const out = await stage1(userId, profile, { limit: opts.limit, offset: opts.offset, unscored: false, filters: opts.filters, minScore, belowMin: opts.belowMin }, log);
    out.jobs = await decorate(userId, profile, out.jobs);
    out.below_min = await decorate(userId, profile, out.below_min);
    const shapeCandidate = (c: Candidate) => ({
      job: c.item, similarity: c.similarity, score: c.score, verdict: c.verdict, match: c.match, match_label: c.match_label,
      skills_have: c.skills_have, skills_missing: c.skills_missing, skills_matched: c.skills_matched, skills_total: c.skills_total,
    });
    const body = {
      mode: out.mode,
      has_more: out.has_more,
      min_score: minScore,
      hidden_below_min: out.hidden_below_min,
      ...(opts.belowMin ? { below_min: out.below_min.map(shapeCandidate) } : {}),
      // ai_only before the stored list exists: only the jobs that already carry an AI score.
      candidates: out.jobs.filter((c) => !opts.filters.ai_only || c.score != null).map(shapeCandidate),
    };
    await redis.set(key, JSON.stringify(body), 'EX', CANDIDATES_KEEP_S).catch(() => undefined);
    return body;
  }));
  let result: any;
  if (hit) {
    try {
      const body = JSON.parse(hit);
      const stale = (cached?.[1]?.[1] as number) < CANDIDATES_KEEP_S - CANDIDATES_TTL_S;
      if (stale) {
        inBackground(key, compute);
      }
      mark('cache', stale ? 'stale' : 'hit');
      result = body;
    } catch { /* recompute */ }
  }
  if (!result) {
    mark('cache', 'miss');
    result = await compute();
  }
  candShortCache.set(shortKey, { expires: Date.now() + CAND_SHORT_CACHE_TTL_MS, data: result });
  if (candShortCache.size > 2000) {
    for (const [k, v] of candShortCache) {
      if (v.expires <= Date.now()) candShortCache.delete(k);
    }
  }
  return result;
}

/** Computes this user's default For you view in the background if it is not cached. Only in a serving process (not the tests). */
export function warmCandidates(userId: string, log: FastifyBaseLogger): void {
  if (!keepWarmStarted()) return;
  inBackground(`cand:warm:${userId}`, async () => {
    const profile = await getProfile(userId);
    if (profile) {
      await candidatesBody(userId, profile, { limit: 50, offset: 0, filters: {} }, log);
    }
  });
}

/** The account's scored matches at or above its min_score, newest first. Backs GET /v1/matches. */
export async function listMatches(userId: string, limit: number, before: Date | null) {
  const { rows } = await pool.query(
    `SELECT ${JOB_ITEM_COLUMNS}, s.score, s.verdict, s.reason, s.matches, s.gaps, s.scored_at
     FROM user_job_scores s
     JOIN jobs j ON j.id = s.job_id
     LEFT JOIN user_profiles p ON p.user_id = s.user_id
     WHERE s.user_id = $1 AND s.score >= ${minScoreSql('p')}
       AND ($2::timestamptz IS NULL OR s.scored_at < $2)
       AND j.status = 'active' AND j.is_flagged = false
     ORDER BY s.scored_at DESC, s.score DESC
     LIMIT $3`,
    [userId, before, limit]
  );
  return rows.map(({ score, verdict, reason, matches, gaps, scored_at, ...job }) => {
    const signals = listingSignals(job);
    return {
      job: { ...job, ...(signals.length > 0 ? { signals } : {}) },
      score,
      reason,
      scored_at,
      ...(verdict ? { verdict, matches: matches ?? [], gaps: gaps ?? [] } : {}),
    };
  });
}

/** One embedding run at a time (the cron route and the admin Tasks tab); null when another is running. */
export const runEmbeddingLocked = (log: FastifyBaseLogger) => withRunLock(EMBED_LOCK, () => recordCron('embed', () => runEmbedding(log)));

/**
 * Starts a background matching run. 'started' at once; the run (minutes) continues in the background. A Redis NX lock
 * (released when the run ends, TTL as a crash backstop) stops a second call from starting another; the pg advisory lock
 * stays as the cross-process backstop.
 */
export async function startMatchRun(model: ModelClient, log: FastifyBaseLogger): Promise<'started' | 'already_running'> {
  const got = await redis.set(MATCH_REDIS_LOCK, '1', 'EX', MATCH_LOCK_TTL_S, 'NX').catch(() => 'OK'); // Redis down: fall back to the advisory lock
  if (got !== 'OK') return 'already_running';
  log.info('Matching run started');
  lastMatchRun = withRunLock(MATCH_LOCK, () => recordCron('match', () => runMatching(model, log)))
    .then((r) => { log.info({ ...(r ?? {}), skippedLocked: !r }, 'Matching run finished (cron)'); return r; })
    .catch((err) => log.error({ err }, 'Matching run failed'))
    .finally(() => redis.del(MATCH_REDIS_LOCK).catch(() => undefined));
  return 'started';
}

export async function matchingRoutes(app: FastifyInstance, opts: { model?: ModelClient } = {}) {
  const model = opts.model ?? geminiClient(undefined, app.log);

  // Rank all: queue (or confirm) this user's stored scores. The list itself is GET /v1/matches/candidates, an instant read once ready.
  // `force` rebuilds now instead of on the next profile change (rate limited, 429 rate_limited).
  app.post("/v1/matches/rank-all", async (request, reply) => {
    const user = await requireUser(request);
    const profile = await getProfile(user.id);
    if (!profile) throw new SaasError(400, "invalid_input", "Profile not found.");
    const body = (request.body as { force?: boolean } | undefined) ?? {};
    const st = await ensureRank(user.id, profile, { force: body.force === true });
    reply.status(202);
    reply.header("Cache-Control", "no-store");
    return statusBody(st, await storedCount(user.id, st));
  });

  app.get("/v1/matches/rank-all/status", async (request, reply) => {
    const user = await requireUser(request);
    const profile = await getProfile(user.id);
    reply.header("Cache-Control", "no-store");
    if (!profile) return statusBody(null);
    const st = await ensureRank(user.id, profile);
    return statusBody(st, await storedCount(user.id, st));
  });

  app.get('/v1/matches', async (request, reply) => {
    const user = await requireUser(request);
    const q = request.query as { limit?: string; before?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 100);
    const before = q.before ? new Date(q.before) : null;
    if (before && Number.isNaN(before.getTime())) throw new SaasError(400, 'invalid_input', '`before` must be an ISO date.');
    reply.header('Cache-Control', 'no-store');
    return { matches: await listMatches(user.id, limit, before) };
  });

  // Stage 1 alone, no AI: the UI's "likely matches" while stage 2 has not scored them. score/verdict are set once it has.
  app.get('/v1/matches/candidates', async (request, reply) => {
    const user = await requireUser(request);
    const q = request.query as Record<string, string | undefined>;
    const int = (v: string | undefined, def: number, min: number, max: number) => Math.min(Math.max(parseInt(v ?? '', 10) || def, min), max);
    const filters = parseCandidateFilters(q);
    const limit = int(q.limit, 50, 1, 200), offset = int(q.offset, 0, 0, 1000);
    // below_min=N: also return up to N of the best candidates under the profile's min_score, as `below_min` (first page only).
    const belowMin = q.below_min ? int(q.below_min, 0, 0, 20) : 0;
    const profile = await getProfile(user.id);
    reply.header('Cache-Control', 'no-store');
    return candidatesBody(user.id, profile, { limit, offset, filters, ...(belowMin ? { belowMin } : {}) }, request.log);
  });

  // The estimated match (no AI call) for jobs the web already lists, e.g. the Jobs tab. Ids that do not exist are left out.
  app.post('/v1/matches/estimate', {
    schema: {
      body: {
        type: 'object', required: ['job_ids'], additionalProperties: false,
        properties: { job_ids: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', format: 'uuid' } } },
      },
    },
  }, async (request, reply) => {
    const user = await requireUser(request);
    const { job_ids } = request.body as { job_ids: string[] };
    const profile = (await getProfile(user.id)) ?? ({ skills: [], target_roles: [] } as unknown as Profile);
    const estimates = await estimateJobs(user.id, profile, job_ids);
    reply.header('Cache-Control', 'no-store');
    return { estimates };
  });

  // Cron, not a browser: any content-type, no CSRF check (src/saas/index.ts).
  app.register(async (cron) => {
    cron.removeAllContentTypeParsers();
    cron.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    cron.post('/v1/cron/match', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      return reply.code(202).send({ status: await startMatchRun(model, request.log) });
    });
    // Run before /v1/cron/match: stage 1 only ranks jobs and profiles that have embeddings.
    cron.post('/v1/cron/embed', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      let result;
      try { result = await runEmbeddingLocked(request.log); }
      catch (err) { if (isTimeout(err)) return { skipped: 'DB busy' }; throw err; } // recorded as a timeout in cron_runs; a retry next tick, not a 500
      if (!result) return reply.code(409).send({ error: 'An embedding run is already in progress.', code: 'conflict' });
      return result;
    });
  });
}
