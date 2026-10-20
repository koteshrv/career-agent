import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { escapeLike, INDIA_PLACE_SQL_RE, locationPattern, secretEquals } from '../app';
import { evaluateJobs, geminiClient, storeScores, type Job, type ModelClient } from './ai';
import { accountFor, entitlementsFor, type Account } from './credits';
import { aiPaused } from './caps';
import { diversify } from './diversify';
import { matchScore } from './matchscore';
import { profileHash, runEmbedding, vectorReady } from './embed';
import { DEFAULT_MIN_SCORE, getProfile, type Profile } from './profile';
import { matchesUrl, matchPushText, pushToUser } from './push';
import { requireUser, SaasError } from './session';
import { pruneDocuments } from './storage';
import { sendTelegramAlerts } from './telegram';

/**
 * Background matching: POST /v1/cron/match scores each paid user's new jobs
 * against their server-side profile (src/saas/profile.ts) with the prompt of
 * POST /v1/ai/evaluate; GET /v1/matches reads the stored scores. It never
 * touches the monthly AI allowances: each user gets MATCH_DAILY_PER_USER scored
 * jobs per UTC day, counted from user_job_scores itself, so a job only counts
 * once its score is stored.
 *
 * Two stages per user: stage1() ranks jobs without AI (embedding similarity
 * after hard filters, or keywords without pgvector), then the LLM scores the
 * best few of them. GET /v1/matches/candidates shows stage 1 directly.
 *
 * Env (read here, like src/saas/ai.ts): MATCH_MAX_PER_USER (per run, default
 * 50), MATCH_DAILY_PER_USER (per UTC day, default 40), MATCH_STAGE1_K (jobs
 * stage 1 returns, default 200), MATCH_STAGE2_N (of those, how many the model
 * scores per run, default 30), MATCH_MAX_PER_COMPANY (places one employer may take in a stage 1 list, default 5).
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
const maxPerCompany = () => Math.max(envInt('MATCH_MAX_PER_COMPANY', 5), 1); // stage 1: one employer's places in a list
const SCORE_RETENTION = '90 days';
const LOOKBACK = '3 days';
const BATCH = 20; // POST /v1/ai/evaluate's per-call maximum
const CONCURRENCY = 3;
const MATCH_LOCK = 727275; // migrate.ts holds 727274
const EMBED_LOCK = 727276;

/** The card fields GET /v1/jobs returns, for `jobs j`. */
export const JOB_ITEM_COLUMNS = `j.id, j.company, j.title, j.location, j.workplace_type, j.country_code, j.employment_type,
  COALESCE(j.apply_url, j.url) AS url, COALESCE(j.posted_at, j.created_at) AS posted_at`;

export const minScoreSql = (p: string) => `COALESCE((${p}.profile->>'min_score')::int, ${DEFAULT_MIN_SCORE})`;

/**
 * Runs `run` unless another call holding `key` is still running (then null).
 * The lock lives on its own connection, which is destroyed afterwards, so a
 * failed unlock can never hand a locked connection back to the pool.
 */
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

/** A JSONB number at `path`, else NULL (the seeder writes metadata straight to Postgres, unvalidated). */
const jsonNum = (path: string) => `CASE WHEN jsonb_typeof(${path}) = 'number' THEN (${path})::text::numeric END`;
/** Years of experience a job asks for: the AI's field, else the seeder's rule-based one (structured_metadata.rules). */
const yoeSql = (k: 'yoe_min' | 'yoe_max') =>
  `COALESCE(${jsonNum(`j.structured_metadata->'${k}'`)}, ${jsonNum(`j.structured_metadata->'rules'->'${k}'`)})`;
const YOE_SLACK = 2;

/**
 * Stage 1's hard filters on `jobs j`, shared by both retrieval paths: active and not flagged, no exclude in the title or
 * company, the work mode, where the user would work (open_to, else preferred_cities and country), and the experience
 * band: a job is kept unless it asks for more than total_yoe + 2 years or tops out below total_yoe - 2. A job or a
 * profile without years passes.
 */
function hardFilters(p: Profile, next: (v: unknown) => string): string {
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
    where += ` AND (j.workplace_type = 'remote' OR j.location ~* ANY(${next(p.preferred_cities.map(locationPattern))}::text[]))`;
  }
  if (p.open_to) {
    // open_to replaces the country rule.
  } else if (p.country === 'IN') {
    where += ` AND (j.country_code = 'IN' OR (j.country_code IS NULL AND (j.location ~* ${next(INDIA_PLACE_SQL_RE)}
      OR j.workplace_type = 'remote' OR j.location IS NULL OR j.location ILIKE '%remote%')))`;
  } else if (p.country) {
    where += ` AND (j.country_code = ${next(p.country)} OR (j.workplace_type = 'remote' AND j.country_code IS NULL))`;
  }
  const yoe = p.total_yoe ?? (p.fresher ? 0 : undefined);
  if (yoe !== undefined) {
    const y = next(yoe);
    where += ` AND (${yoeSql('yoe_min')} IS NULL OR ${yoeSql('yoe_min')} <= ${y}::numeric + ${YOE_SLACK})
      AND (${yoeSql('yoe_max')} IS NULL OR ${yoeSql('yoe_max')} >= ${y}::numeric - ${YOE_SLACK})`;
  }
  return where;
}

export interface Candidate extends Job {
  similarity: number | null; score: number | null; item: Record<string, unknown>;
  /** matchscore.ts: the estimated 0-100 match and how many of the profile's skills the job mentions. */
  match: number; skills_matched: number | null; skills_total: number;
}

/**
 * Stage 1: up to `limit` jobs for this user, best first, without any model call.
 *   - 'vector': the hard filters, then cosine similarity between the job's and the profile's embeddings (pgvector,
 *     HNSW with an iterative scan so the filters do not starve the index). Needs a profile embedding made from the
 *     current profile (POST /v1/cron/embed); jobs not embedded yet wait for the next embedding run.
 *   - 'keyword', when pgvector, the profile's embedding or the vector query is missing: the matcher's original path,
 *     the hard filters plus a title that matches a target role, from the last LOOKBACK, ranked by ts_rank_cd of the
 *     skills over the posting, then newest first.
 * `unscored`: leave out jobs this user already has a score for (the NOT EXISTS, not a "since the last run" bound, is
 * what makes a re-run safe and lets jobs left over by a cap be picked up next time).
 */
export async function stage1(
  userId: string, p: Profile, limit: number, unscored: boolean, log: FastifyBaseLogger
): Promise<{ mode: 'vector' | 'keyword'; jobs: Candidate[] }> {
  const params: unknown[] = [userId];
  const next = (v: unknown) => `$${params.push(v)}`;
  let where = hardFilters(p, next);
  if (unscored) where += ` AND s.job_id IS NULL`;
  const select = `SELECT ${JOB_ITEM_COLUMNS}, s.score,
      left(coalesce(j.cleaned_description, j.raw_description, ''), 4000) AS description`;
  const from = `FROM jobs j LEFT JOIN user_job_scores s ON s.user_id = $1 AND s.job_id = j.id`;
  // Best match first (ties: closer vectors first), the same for both paths so a list reads alike either way.
  const shape = (rows: any[]): Candidate[] => rows.map(({ description, score, similarity, ...item }) => ({
    id: item.id, title: item.title, company: item.company, location: item.location ?? undefined, description,
    similarity: similarity ?? null, score: score ?? null, item,
    ...matchScore(p, { title: item.title, description }, similarity ?? null),
  })).sort((a, b) => b.match - a.match || (b.similarity ?? 0) - (a.similarity ?? 0));

  if (await vectorReady()) {
    const { rows } = await pool.query('SELECT embedding::text, profile_hash FROM profile_embeddings WHERE user_id = $1', [userId]);
    if (rows[0] && rows[0].profile_hash === profileHash(p)) {
      // Fetch extra: copies and the per-company cap are dropped afterwards, and `limit` jobs must still come back.
      const fetch = Math.min(limit * 4, 1000);
      const vp = [...params, rows[0].embedding, fetch];
      const q = `$${vp.length - 1}`;
      // A transaction of its own for the SET LOCALs; any error (an old pgvector without iterative scans) falls back.
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
        await client.query(`SET LOCAL hnsw.ef_search = ${Math.min(Math.max(fetch, 200), 1000)}`);
        const res = await client.query(
          `${select}, 1 - (e.embedding <=> ${q}::vector) AS similarity
           ${from} JOIN job_embeddings e ON e.job_id = j.id
           WHERE ${where} ORDER BY e.embedding <=> ${q}::vector LIMIT $${vp.length}`,
          vp
        );
        await client.query('COMMIT');
        // relaxed_order may return a near neighbour slightly out of place; shape() sorts by match anyway.
        return { mode: 'vector', jobs: diversify(shape(res.rows), limit, maxPerCompany()) };
      } catch (err) {
        broken = true;
        log.warn({ err, userId }, 'Vector retrieval failed; using the keyword path');
      } finally {
        client.release(broken);
      }
    }
  }

  if (!p.target_roles.length) return { mode: 'keyword', jobs: [] };
  where += ` AND j.created_at > now() - INTERVAL '${LOOKBACK}' AND j.title ILIKE ANY(${next(patterns(p.target_roles))}::text[])`;
  const skills = p.skills.length ? next(p.skills.join(' or ')) : null;
  const rank = skills ? `ts_rank_cd(j.search_tsv, websearch_to_tsquery('english', ${skills}), 33) DESC, ` : '';
  const { rows } = await pool.query(
    `${select} ${from} WHERE ${where} ORDER BY ${rank}j.created_at DESC LIMIT ${next(limit)}`,
    params
  );
  return { mode: 'keyword', jobs: shape(rows) };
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
      ? `(${inIndia} AND (j.workplace_type = 'remote' OR j.location ~* ANY(${next(p.preferred_cities.map(locationPattern))}::text[])))`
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

type Alert = { userId: string; text: string };

/**
 * Scores one user's new jobs; returns how many were stored, and sends one push listing the new ones at or above
 * min_score when the user turned push on. The same text, with a link, goes on `alerts` for Telegram.
 */
async function matchUser(
  model: ModelClient, userId: string, account: Account, profile: Profile, log: FastifyBaseLogger, alerts: Alert[]
): Promise<number> {
  const pro = entitlementsFor(account.plan).includes('ai_evaluate');
  if (!pro && !matchAllUsers()) return 0;
  // Stage 2 scores the best stage2N() of stage 1's stage1K(), within the run and daily allowances.
  const budget = Math.min(maxPerUser(), stage2N(), (pro ? dailyPerUser() : dailyFree()) - (await scoredToday(userId)));
  if (budget <= 0) return 0;
  const jobs: Job[] = (await stage1(userId, profile, stage1K(), true, log)).jobs.slice(0, budget)
    .map(({ id, title, company, location, description }) => ({ id, title, company, location, description }));
  // The model sees what describes the candidate: not the digest, push and location settings, and not pay, which it cannot score.
  const {
    min_score: _m, digest_enabled: _d, digest_frequency: _f, digest_weekday: _w, push_enabled: _p, open_to: _o,
    current_ctc_lpa: _c, expected_ctc_lpa: _e, ...candidate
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
    .map((s) => ({ company: byId.get(s.job_id)?.company ?? '', title: byId.get(s.job_id)?.title ?? '', score: s.score }));
  if (fresh.length) {
    const text = matchPushText(fresh, minScore);
    if (profile.push_enabled) await pushToUser(userId, text, matchesUrl(), log);
    alerts.push({ userId, text: `${text}\n\n${matchesUrl()}` });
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
        // Free, Basic or lapsed accounts are not counted at all: background matching is Pro-only (or MATCH_ALL_USERS).
        const account = await accountFor(row.user_id);
        if (account.plan !== 'pro' && !matchAllUsers()) continue;
        users++;
        const n = await matchUser(model, row.user_id, account, row.profile, log, alerts);
        scored += n;
        if (n === 0) skipped++;
      } catch (err) {
        skipped++;
        log.error({ err, userId: row.user_id }, 'Matching failed for a user');
      }
    }
  }));
  if (users) log.info({ users, scored, skipped }, 'Matching run finished');
  // After the run, one at a time: Telegram's rate limit is global, and the three workers above would share it.
  await sendTelegramAlerts(alerts, log).catch((err) => log.warn({ err }, 'Telegram alerts failed'));
  await pruneScores(log).catch((err) => log.warn({ err }, 'Pruning old match scores failed'));
  await pruneDocuments(log).catch((err) => log.warn({ err }, 'Pruning old documents failed'));
  return { users, scored, skipped };
}

export async function matchingRoutes(app: FastifyInstance, opts: { model?: ModelClient } = {}) {
  const model = opts.model ?? geminiClient(undefined, app.log);

  app.get('/v1/matches', async (request, reply) => {
    const user = await requireUser(request);
    const q = request.query as { limit?: string; before?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 100);
    const before = q.before ? new Date(q.before) : null;
    if (before && Number.isNaN(before.getTime())) throw new SaasError(400, 'invalid_input', '`before` must be an ISO date.');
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
      [user.id, before, limit]
    );
    reply.header('Cache-Control', 'no-store');
    return {
      matches: rows.map(({ score, verdict, reason, matches, gaps, scored_at, ...job }) => ({
        job, score, reason, scored_at, ...(verdict ? { verdict, matches: matches ?? [], gaps: gaps ?? [] } : {}),
      })),
    };
  });

  // Stage 1 alone, no AI: the UI's "likely matches" while stage 2 has not scored them. score is set once it has.
  app.get('/v1/matches/candidates', async (request, reply) => {
    const user = await requireUser(request);
    const q = request.query as { limit?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 200);
    const profile = await getProfile(user.id);
    const { mode, jobs } = profile ? await stage1(user.id, profile, limit, false, request.log) : { mode: 'keyword', jobs: [] };
    reply.header('Cache-Control', 'no-store');
    return {
      mode,
      candidates: jobs.map((c) => ({
        job: c.item, similarity: c.similarity, score: c.score, match: c.match, skills_matched: c.skills_matched, skills_total: c.skills_total,
      })),
    };
  });

  // Cron, not a browser: any content-type, no CSRF check (src/saas/index.ts).
  app.register(async (cron) => {
    cron.removeAllContentTypeParsers();
    cron.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    cron.post('/v1/cron/match', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      const result = await withRunLock(MATCH_LOCK, () => runMatching(model, request.log));
      if (!result) return reply.code(409).send({ error: 'A matching run is already in progress.', code: 'conflict' });
      return result;
    });
    // Run before /v1/cron/match: stage 1 only ranks jobs and profiles that have embeddings.
    cron.post('/v1/cron/embed', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      const result = await withRunLock(EMBED_LOCK, () => runEmbedding(request.log));
      if (!result) return reply.code(409).send({ error: 'An embedding run is already in progress.', code: 'conflict' });
      return result;
    });
  });
}
