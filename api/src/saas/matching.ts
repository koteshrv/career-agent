import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import fs from 'node:fs';
import { singleFlight } from './singleflight';
import { mark, timed } from '../timing';
import { inBackground, keepWarmStarted } from '../warm';
import { config } from '../config';
import { createHash } from 'node:crypto';
import { pool } from '../db';
import { redis } from '../redis';
import { filtersFromParams } from '../search/nlquery';
import { escapeLike, INDIA_PLACE_SQL_RE, locationPattern, secretEquals } from '../app';
import { executeRankBuild, type RankWorkerData, type RankWorkerMessage } from './rank-worker.js';
import { evaluateJobs, geminiClient, payLpa, storeScores, type Job, type ModelClient } from './ai';
import { accountFor, entitlementsFor, type Account } from './credits';
import { aiPaused } from './caps';
import { diversify } from './diversify';
import { GROUP_KEY, JOB_FLAG_COLUMNS, withGroupInfo } from '../groups';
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

const YOE_SLACK = 2;

/**
 * Stage 1's hard filters on `jobs j`, shared by both retrieval paths: active and not flagged, no exclude in the title or
 * company, the work mode, where the user would work (open_to, else preferred_cities and country), and the experience
 * band: a job is kept unless it asks for more than total_yoe + 2 years or tops out below total_yoe - 2. A job or a
 * profile without years passes.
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
  const yoe = p.total_yoe ?? (p.fresher ? 0 : undefined);
  if (yoe !== undefined) {
    const y = next(yoe);
    where += ` AND (j.yoe_min IS NULL OR j.yoe_min <= ${y}::numeric + ${YOE_SLACK})
      AND (j.yoe_max IS NULL OR j.yoe_max >= ${y}::numeric - ${YOE_SLACK})`;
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
  yoe_min?: number; yoe_max?: number; seniority?: string;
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
  if (f.seniority) w += ` AND j.seniority = ${next(f.seniority)}`;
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
      gk, group_id, id: item.id, title: item.title, company: item.company, location: item.location ?? undefined, description, pay_lpa: payLpa(meta),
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
export async function stage1(
  userId: string, p: Profile, opts: { limit: number; offset?: number; unscored: boolean; filters?: CandidateFilters; minScore?: number; belowMin?: number }, log: FastifyBaseLogger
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
  // descriptions and metadata blobs out of TOAST was most of For you's seconds on the Pi. The cron still needs the text.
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
      const { rows } = await pool.query(
        `WITH tt AS (SELECT j.id ${from} WHERE ${titleWhere} ORDER BY j.created_at DESC LIMIT ${KEYWORD_POOL}),
         bb AS (SELECT j.id ${from} WHERE ${where} AND (SELECT count(*) FROM tt) < ${KEYWORD_POOL} ORDER BY j.created_at DESC LIMIT ${KEYWORD_POOL}),
         kw AS (SELECT j.id, ts_rank_cd(j.search_tsv, ${t}, 33) AS kw_rank FROM (SELECT id FROM tt UNION SELECT id FROM bb) c JOIN jobs j ON j.id = c.id),
         top AS (SELECT id, kw_rank FROM kw ORDER BY kw_rank DESC, id LIMIT ${nextK(fetch)})
         ${select} ${from} JOIN top ON top.id = j.id ORDER BY top.kw_rank DESC, j.id`, kp
      );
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
    const { rows } = await pool.query(
      `WITH top AS (${pools.join(' UNION ')})
       ${select} ${from} JOIN top ON top.id = j.id ORDER BY ${overlap} DESC, j.created_at DESC, j.id`, kp
    );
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
  ranked = ranked.filter((c) => !seenGroups.has(c.gk) && seenGroups.add(c.gk));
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
  const jobs: Job[] = (await stage1(userId, profile, { limit: stage1K(), unscored: true }, log)).jobs.slice(0, budget)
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
        const n = await matchUser(model, row.user_id, account, row.profile, log, alerts);
        scored += n;
        // The scores just stored busted this user's cached list; compute the default view now so their next visit is instant.
        if (n > 0) await candidatesBody(row.user_id, row.profile, { limit: 50, offset: 0, filters: {} }, log).catch(() => undefined);
        if (n === 0) skipped++;
      } catch (err) {
        skipped++;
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
 * bar still hides the job). Measured on a real profile (docs/ESTIMATE_VALIDATION.md, "Calibration on a real profile"): a gate of
 * 70 hid most of the jobs the AI rates 80+; 60 lists about 2.7x as many Pro jobs (the AI rates about 3 in 5 of the extra ones 70+, from a small sample).
 * They sort after the jobs that clear the bar (same score order), so the top of the list does not change.
 */
export const RANK_ALL_MARGIN = 10;
/** The estimate's bar for a Rank all build: min_score less the margin, never below 0. */
export const rankAllBar = (minScore: number, margin = RANK_ALL_MARGIN) => Math.max(minScore - margin, 0);

/** Part of the cache key: bump when the body's order or shape changes, so lists cached by an older build are not served. v2: ordered by the shown score, cut at min_score. */
const CANDIDATES_VERSION = 3; // 3: group fields, seeder flags, hidden jobs left out
// Concurrent identical requests in this process share one computation (single-flight); settled entries are deleted, so errors are never cached.
const candidatesInflight = new Map<string, Promise<unknown>>();
export const EXACT_SNAP_DEPTH = 3000;
export const EXACT_SNAP_TTL_S = 3600; // 1 hour freshness TTL
const exactInflight = new Map<string, Promise<string[] | null>>();

export const candVersionKey = (userId: string) => `cand:ver:${userId}`;

export async function getJobsChangedMarker(): Promise<string> {
  const { rows } = await pool.query("SELECT max(created_at) AS m FROM jobs");
  if (!rows[0]?.m) return new Date().toISOString().slice(0, 13);
  return new Date(rows[0].m).toISOString().slice(0, 13);
}

export const exactRankKey = (profile: Profile, filters: CandidateFilters = {}, jobsMarker = "") =>
  `${profileHash(profile)}:${jobsMarker}:${createHash("sha256").update(JSON.stringify(filters)).digest("hex").slice(0, 16)}`;
export const exactSnapKey = (userId: string, ver: string, profile: Profile, filters: CandidateFilters = {}, jobsMarker = "") =>
  `exact:snap:${userId}:${ver}:${exactRankKey(profile, filters, jobsMarker)}`;
export const skillOverlapSnapKey = (userId: string, ver: string, profile: Profile, filters: CandidateFilters = {}, jobsMarker = "") =>
  `exact:snap:free:${userId}:${ver}:${exactRankKey(profile, filters, jobsMarker)}`;
export const SKILL_OVERLAP_SNAP_TTL_S = parseInt(process.env.RANK_ALL_CACHE_TTL_S || "600", 10) || 600;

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
  // cities may be an array (JSON body) or comma-separated (query string); same parser as GET /v1/jobs.
  const rawCities = (raw as Record<string, unknown>)?.cities;
  const x = filtersFromParams({ ...q, cities: Array.isArray(rawCities) ? rawCities.join(',') : q.cities });
  if (x.cities) filters.cities = x.cities;
  for (const k of ['yoe_min', 'yoe_max', 'seniority'] as const) if (x[k] !== undefined) (filters as any)[k] = x[k];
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

export interface LockHeartbeat {
  stop: () => void;
}

/**
 * Periodically extends TTL on redis lock keys to keep them alive while a build is in progress.
 * If the process dies or crashes, the heartbeat stops and locks naturally expire (short 90s TTL).
 */
export function startLockHeartbeat(
  redisClient: { expire: (key: string, seconds: number) => Promise<unknown> },
  keys: string[],
  ttlSeconds = 90,
  intervalMs = 30000
): LockHeartbeat {
  const timer = setInterval(() => {
    for (const key of keys) {
      if (key) {
        redisClient.expire(key, ttlSeconds).catch(() => undefined);
      }
    }
  }, intervalMs);
  timer.unref();

  return {
    stop: () => clearInterval(timer),
  };
}

/**
 * Spawns a dedicated Node worker_thread to execute the CPU-intensive exact matchScore build off the API event loop.
 */
export function spawnRankWorker(
  data: RankWorkerData,
  onProgress?: (scanned: number, total_estimate: number | null) => void
): Promise<{ rankedIds: string[]; scanned: number; total_estimate: number | null }> {
  return new Promise((resolve, reject) => {
    const jsPath = path.resolve(__dirname, 'rank-worker.js');
    const distPath = path.resolve(__dirname, '../../dist/saas/rank-worker.js');
    const tsPath = path.resolve(__dirname, 'rank-worker.ts');
    const workerPath = fs.existsSync(jsPath)
      ? jsPath
      : fs.existsSync(distPath)
        ? distPath
        : tsPath;
    const isTs = workerPath.endsWith('.ts');
    let tsxImport: string | null = null;
    if (isTs) {
      try {
        tsxImport = require.resolve('tsx');
      } catch {
        tsxImport = 'tsx';
      }
    }
    const execArgv = isTs && tsxImport ? ['--import', tsxImport] : process.execArgv;

    const worker = new Worker(workerPath, {
      workerData: data,
      execArgv,
    });

    worker.on('message', (msg: RankWorkerMessage) => {
      if (msg.type === 'progress') {
        onProgress?.(msg.scanned, msg.total_estimate);
      } else if (msg.type === 'done') {
        resolve({ rankedIds: msg.rankedIds, scanned: msg.scanned, total_estimate: msg.total_estimate });
      } else if (msg.type === 'error') {
        reject(new Error(msg.error));
      }
    });

    worker.on('error', (err) => {
      reject(err);
    });

    worker.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`Worker stopped with exit code ${code}`));
      }
    });
  });
}

/**
 * Computes the full-set exact blended matchScore ranking across all jobs passing hard filters.
 * Runs in a dedicated worker thread with low CPU impact, guarded by Redis lock with heartbeat.
 */
export async function buildExactSnapshot(
  userId: string,
  profile: Profile,
  filters: CandidateFilters = {},
  jobsMarker = "",
  log?: FastifyBaseLogger
): Promise<string[] | null> {
  const ver = (await redis.get(candVersionKey(userId)).catch(() => null)) ?? "0";
  const marker = jobsMarker || (await getJobsChangedMarker().catch(() => ""));
  const key = exactSnapKey(userId, ver, profile, filters, marker);
  const lockKey = `${key}:lock`;

  const acquired = await redis.set(lockKey, "1", "EX", 90, "NX").catch(() => "OK");
  if (acquired !== "OK") return null;

  const heartbeat = startLockHeartbeat(redis, [lockKey], 90, 30000);

  return singleFlight(exactInflight, key, async () => {
    try {
      const vec = await profileVector(userId, profile);
      const workerResult = await spawnRankWorker({
        userId,
        profile,
        filters,
        databaseUrl: config.databaseUrl,
        minScore: profile.min_score ?? DEFAULT_MIN_SCORE,
        exactSnapDepth: EXACT_SNAP_DEPTH,
        profileVec: vec,
      });

      await redis.set(key, JSON.stringify(workerResult.rankedIds), "EX", EXACT_SNAP_TTL_S).catch(() => undefined);
      return workerResult.rankedIds;
    } catch (err) {
      log?.warn?.({ err, userId }, "Exact snapshot worker build failed");
      return null;
    } finally {
      heartbeat.stop();
      await redis.del(lockKey).catch(() => undefined);
    }
  });
}

/**
 * The body of GET /v1/matches/candidates. If an exact ranking snapshot exists for this profile and filters,
 * pages are served directly from it with 100% exact coverage. The first request before a snapshot exists
 * falls back to the fast retrieval path (stage1) and kicks off a background build of the exact snapshot.
 */

interface CandShortCacheEntry {
  expires: number;
  data: any;
}
const candShortCache = new Map<string, CandShortCacheEntry>();
const CAND_SHORT_CACHE_TTL_MS = 60_000;
export async function candidatesBody(
  userId: string, profile: Profile | null, opts: { limit: number; offset: number; filters: CandidateFilters; belowMin?: number }, log: FastifyBaseLogger
) {
  if (!profile) return { mode: 'keyword' as const, has_more: false, min_score: DEFAULT_MIN_SCORE, hidden_below_min: 0, candidates: [] };
  const shortKey = `${userId}:${JSON.stringify([opts.filters, opts.limit, opts.offset, opts.belowMin ?? 0])}`;
  const memHit = candShortCache.get(shortKey);
  if (memHit && Date.now() < memHit.expires) {
    return memHit.data;
  }
  const ver = (await redis.get(candVersionKey(userId)).catch(() => null)) ?? '0';
  const key = `cand:${userId}:${ver}:${createHash('sha256').update(JSON.stringify([CANDIDATES_VERSION, opts, profile])).digest('hex').slice(0, 32)}`;
  const cached = await redis.pipeline().get(key).ttl(key).exec().catch(() => null);
  const hit = cached?.[0]?.[1] as string | null | undefined;
  const compute = () => singleFlight(candidatesInflight, key, () => timed('candidates_compute', async () => {
    const minScore = profile.min_score ?? DEFAULT_MIN_SCORE;

    // Check for cached exact or skill overlap snapshot
    const jobsMarker = await getJobsChangedMarker().catch(() => "");
    const exactKey = exactSnapKey(userId, ver, profile, opts.filters, jobsMarker);
    const freeKey = skillOverlapSnapKey(userId, ver, profile, opts.filters, jobsMarker);

    let snapData = await redis.get(exactKey).catch(() => null);
    let isFreeSnapshot = false;
    if (!snapData) {
      snapData = await redis.get(freeKey).catch(() => null);
      if (snapData) isFreeSnapshot = true;
    }
    const candidateMode: 'exact' | 'skill_overlap' = isFreeSnapshot ? 'skill_overlap' : 'exact';

    // The below-minimum tail needs stage 1's counts; the exact snapshot only holds the shown list.
    if (snapData && !opts.belowMin) {
      try {
        const rankedIds = JSON.parse(snapData) as string[];
        const pageIds = rankedIds.slice(opts.offset, opts.offset + opts.limit);
        const has_more = rankedIds.length > opts.offset + opts.limit;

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
          let sims = new Map<string, number>();
          if (!isFreeSnapshot) {
            const vec = await profileVector(userId, profile);
            sims = await similarities(vec, pageIds);
          }
          const byId = new Map(rows.map((r) => [r.id, { ...r, similarity: isFreeSnapshot ? null : (sims.get(r.id) ?? null) }]));
          const ordered = pageIds.map((id) => byId.get(id)).filter(Boolean);
          let jobs = shape(profile, ordered);
          jobs = await decorate(userId, profile, jobs);
          const shapeCandidate = (c: Candidate) => ({
            job: c.item, similarity: c.similarity, score: c.score, verdict: c.verdict, match: c.match, match_label: c.match_label,
            skills_have: c.skills_have, skills_missing: c.skills_missing, skills_matched: c.skills_matched, skills_total: c.skills_total,
          });
          const body = {
            mode: candidateMode,
            has_more,
            min_score: minScore,
            hidden_below_min: 0,
            candidates: jobs.map(shapeCandidate),
          };
          await redis.set(key, JSON.stringify(body), 'EX', CANDIDATES_KEEP_S).catch(() => undefined);
          return body;
        } else if (opts.offset >= rankedIds.length) {
          const body = {
            mode: candidateMode,
            has_more: false,
            min_score: minScore,
            hidden_below_min: 0,
            candidates: [],
          };
          await redis.set(key, JSON.stringify(body), 'EX', CANDIDATES_KEEP_S).catch(() => undefined);
          return body;
        }
      } catch (err) {
        log.warn({ err, userId }, 'Failed to serve candidates from exact snapshot; falling back to stage1');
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
      candidates: out.jobs.map(shapeCandidate),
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
export const runEmbeddingLocked = (log: FastifyBaseLogger) => withRunLock(EMBED_LOCK, () => runEmbedding(log));

/**
 * Starts a background matching run. 'started' at once; the run (minutes) continues in the background. A Redis NX lock
 * (released when the run ends, TTL as a crash backstop) stops a second call from starting another; the pg advisory lock
 * stays as the cross-process backstop.
 */
export async function startMatchRun(model: ModelClient, log: FastifyBaseLogger): Promise<'started' | 'already_running'> {
  const got = await redis.set(MATCH_REDIS_LOCK, '1', 'EX', MATCH_LOCK_TTL_S, 'NX').catch(() => 'OK'); // Redis down: fall back to the advisory lock
  if (got !== 'OK') return 'already_running';
  log.info('Matching run started');
  lastMatchRun = withRunLock(MATCH_LOCK, () => runMatching(model, log))
    .then((r) => { log.info({ ...(r ?? {}), skippedLocked: !r }, 'Matching run finished (cron)'); return r; })
    .catch((err) => log.error({ err }, 'Matching run failed'))
    .finally(() => redis.del(MATCH_REDIS_LOCK).catch(() => undefined));
  return 'started';
}

export async function matchingRoutes(app: FastifyInstance, opts: { model?: ModelClient } = {}) {
  const model = opts.model ?? geminiClient(undefined, app.log);

  // On-demand full-set exact ranking (All signed-in users: free gets skill-overlap ranking, Pro gets full exact ranking)
  app.post("/v1/matches/rank-all", async (request, reply) => {
    const user = await requireUser(request);
    const account = await accountFor(user.id);
    const isPro = account.plan === "pro";
    const rankingMode: 'exact' | 'skill_overlap' = isPro ? 'exact' : 'skill_overlap';

    const profile = await getProfile(user.id);
    if (!profile) throw new SaasError(400, "invalid_input", "Profile not found.");

    const body = (request.body as { filters?: CandidateFilters } | undefined) ?? {};
    const filters = parseCandidateFilters((body.filters ?? {}) as Record<string, unknown>);

    const jobsMarker = await getJobsChangedMarker().catch(() => "");
    const ver = (await redis.get(candVersionKey(user.id)).catch(() => null)) ?? "0";
    const snapKey = isPro
      ? exactSnapKey(user.id, ver, profile, filters, jobsMarker)
      : skillOverlapSnapKey(user.id, ver, profile, filters, jobsMarker);

    // If already cached in Redis, return ready immediately without consuming quota or locking
    const cachedSnap = await redis.get(snapKey).catch(() => null);
    if (cachedSnap) {
      const rankedIds = JSON.parse(cachedSnap) as string[];
      reply.status(202);
      reply.header("Cache-Control", "no-store");
      return {
        state: "ready" as const,
        mode: rankingMode,
        started_at: new Date().toISOString(),
        finished_at: new Date().toISOString(),
        ranked: rankedIds.length,
        depth: EXACT_SNAP_DEPTH,
        progress: {
          scanned: rankedIds.length,
          total_estimate: rankedIds.length,
        },
      };
    }

    // 1. Per-user cooldown: Pro default 50 (RANK_ALL_DAILY), Free default 10 (RANK_ALL_DAILY_FREE) per 24 hours
    const defaultLimit = isPro ? 50 : 10;
    const envLimit = isPro ? process.env.RANK_ALL_DAILY : process.env.RANK_ALL_DAILY_FREE;
    const dailyLimit = parseInt(envLimit || String(defaultLimit), 10) || defaultLimit;
    const userDailyKey = `rank_all:daily:${user.id}`;
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    await redis.zremrangebyscore(userDailyKey, "-inf", oneDayAgo).catch(() => undefined);
    const count = await redis.zcard(userDailyKey).catch(() => 0);
    if (count >= dailyLimit) {
      throw new SaasError(429, "daily_limit", `Daily rank-all limit reached (${dailyLimit} builds per 24 hours).`, 86400);
    }

    // 2. One build at a time per user (User lock, short TTL 90s extended by heartbeat)
    const userLockKey = `rank_all:user_lock:${user.id}`;
    const acquiredUserLock = await redis.set(userLockKey, "1", "EX", 90, "NX").catch(() => null);
    if (!acquiredUserLock) {
      throw new SaasError(409, "conflict", "A ranking build is already in progress for your account.");
    }

    // Record usage
    await redis.zadd(userDailyKey, now, `${now}`).catch(() => undefined);
    await redis.expire(userDailyKey, 86400).catch(() => undefined);

    // Lock heartbeat: extends TTL to 90s every 30s while running
    const heartbeat = startLockHeartbeat(redis, [userLockKey], 90, 30000);

    const startedAt = new Date().toISOString();
    const statusKey = `rank_all:status:${user.id}`;
    const initialStatus = {
      state: "running" as const,
      mode: rankingMode,
      started_at: startedAt,
      finished_at: null,
      ranked: null,
      depth: EXACT_SNAP_DEPTH,
      progress: {
        scanned: 0,
        total_estimate: null as number | null,
      },
    };
    await redis.set(statusKey, JSON.stringify(initialStatus), "EX", 86400).catch(() => undefined);

    // Run scoring asynchronously (cheap skill_overlap in-process, exact in worker thread)
    (async () => {
      try {
        const vec = isPro ? await profileVector(user.id, profile) : null;
        const snapTtl = isPro ? EXACT_SNAP_TTL_S : SKILL_OVERLAP_SNAP_TTL_S;

        const workerData = {
          userId: user.id,
          profile,
          filters,
          databaseUrl: config.databaseUrl,
          minScore: profile.min_score ?? DEFAULT_MIN_SCORE,
          gateMargin: RANK_ALL_MARGIN,
          exactSnapDepth: EXACT_SNAP_DEPTH,
          profileVec: vec,
          rankingMode,
        };

        const onProgress = async (scanned: number, total_estimate: number | null) => {
          const progressStatus = {
            state: "running" as const,
            mode: rankingMode,
            started_at: startedAt,
            finished_at: null,
            ranked: null,
            depth: EXACT_SNAP_DEPTH,
            progress: {
              scanned,
              total_estimate,
            },
          };
          await redis.set(statusKey, JSON.stringify(progressStatus), "EX", 86400).catch(() => undefined);
        };

        const workerResult = isPro && rankingMode === 'exact'
          ? await spawnRankWorker(workerData, onProgress)
          : await executeRankBuild(workerData, onProgress);

        await redis.set(snapKey, JSON.stringify(workerResult.rankedIds), "EX", snapTtl).catch(() => undefined);

        const finishedAt = new Date().toISOString();
        const readyStatus = {
          state: "ready" as const,
          mode: rankingMode,
          started_at: startedAt,
          finished_at: finishedAt,
          ranked: workerResult.rankedIds.length,
          depth: EXACT_SNAP_DEPTH,
          progress: {
            scanned: workerResult.scanned,
            total_estimate: workerResult.total_estimate,
          },
        };
        await redis.set(statusKey, JSON.stringify(readyStatus), "EX", 86400).catch(() => undefined);
      } catch (err) {
        request.log.error({ err, userId: user.id }, "Background rank-all build failed");
        const idleStatus = {
          state: "idle" as const,
          mode: rankingMode,
          started_at: startedAt,
          finished_at: new Date().toISOString(),
          ranked: null,
          depth: EXACT_SNAP_DEPTH,
          progress: null,
        };
        await redis.set(statusKey, JSON.stringify(idleStatus), "EX", 86400).catch(() => undefined);
      } finally {
        heartbeat.stop();
        await redis.del(userLockKey).catch(() => undefined);
      }
    })();

    reply.status(202);
    reply.header("Cache-Control", "no-store");
    return initialStatus;
  });

  // Status of on-demand ranking (all signed-in users)
  app.get("/v1/matches/rank-all/status", async (request, reply) => {
    const user = await requireUser(request);
    const statusKey = `rank_all:status:${user.id}`;
    const raw = await redis.get(statusKey).catch(() => null);
    reply.header("Cache-Control", "no-store");
    if (!raw) {
      return {
        state: "idle" as const,
        started_at: null,
        finished_at: null,
        ranked: null,
        depth: EXACT_SNAP_DEPTH,
        progress: null,
      };
    }
    const status = JSON.parse(raw);
    if (status.state === "running") {
      const userLockKey = `rank_all:user_lock:${user.id}`;
      const locked = await redis.get(userLockKey).catch(() => null);
      if (!locked) {
        status.state = "idle";
        status.progress = null;
      }
    }
    return status;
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
      const result = await runEmbeddingLocked(request.log);
      if (!result) return reply.code(409).send({ error: 'An embedding run is already in progress.', code: 'conflict' });
      return result;
    });
  });
}
