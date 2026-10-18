import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { escapeLike, INDIA_PLACE_SQL_RE, locationPattern, secretEquals } from '../app';
import { evaluateJobs, geminiClient, type Job, type ModelClient } from './ai';
import { accountFor, entitlementsFor, type Account } from './credits';
import { aiPaused } from './caps';
import { DEFAULT_MIN_SCORE, type Profile } from './profile';
import { matchesUrl, matchPushText, pushToUser } from './push';
import { requireUser, SaasError } from './session';
import { pruneDocuments } from './storage';

/**
 * Background matching: POST /v1/cron/match scores each paid user's new jobs
 * against their server-side profile (src/saas/profile.ts) with the prompt of
 * POST /v1/ai/evaluate; GET /v1/matches reads the stored scores. It never
 * touches the monthly AI credits: each user gets MATCH_DAILY_PER_USER scored
 * jobs per UTC day, counted from user_job_scores itself, so a job only counts
 * once its score is stored.
 *
 * Env (read here, like src/saas/ai.ts): MATCH_MAX_PER_USER (per run, default
 * 50), MATCH_DAILY_PER_USER (per UTC day, default 40).
 */
const envInt = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const maxPerUser = () => envInt('MATCH_MAX_PER_USER', 50);
const dailyPerUser = () => envInt('MATCH_DAILY_PER_USER', 40);
const SCORE_RETENTION = '90 days';
const LOOKBACK = '3 days';
const BATCH = 20; // POST /v1/ai/evaluate's per-call maximum
const CONCURRENCY = 3;
const MATCH_LOCK = 727275; // migrate.ts holds 727274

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
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS got', [key]);
    return rows[0].got ? await run() : null;
  } finally {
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
 * Active jobs from the last LOOKBACK this user has no score for, newest
 * first: title matches a target role, neither title nor company matches an
 * exclude, and in the profile's country (same rule as GET /v1/jobs?country=).
 * The NOT EXISTS, not a "since the last run" bound, is what makes a re-run
 * safe, and it lets jobs left over by a cap be picked up on the next run.
 */
async function candidates(userId: string, p: Profile, limit: number): Promise<Job[]> {
  const params: unknown[] = [userId, patterns(p.target_roles)];
  const next = (v: unknown) => `$${params.push(v)}`;
  let where = `j.status = 'active' AND j.is_flagged = false AND j.created_at > now() - INTERVAL '${LOOKBACK}'
    AND j.title ILIKE ANY($2::text[])
    AND NOT EXISTS (SELECT 1 FROM user_job_scores s WHERE s.user_id = $1 AND s.job_id = j.id)`;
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
  const { rows } = await pool.query(
    `SELECT j.id::text, j.title, j.company, j.location,
            left(coalesce(j.cleaned_description, j.raw_description, ''), 4000) AS description
     FROM jobs j WHERE ${where} ORDER BY j.created_at DESC LIMIT ${next(limit)}`,
    params
  );
  return rows;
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

/**
 * clock_timestamp() gives each row its own scored_at, so paging GET
 * /v1/matches by `before` never skips rows that would share one. Rows go in
 * lowest score first, so within a batch the best match is the newest.
 */
async function storeScores(
  userId: string, results: { id: string; score: number; reason: string }[]
): Promise<{ job_id: string; score: number }[]> {
  const sorted = [...results].sort((a, b) => a.score - b.score);
  const { rows } = await pool.query(
    `INSERT INTO user_job_scores (user_id, job_id, score, reason, scored_at)
     SELECT $1, r.job_id, r.score, r.reason, clock_timestamp()
     FROM unnest($2::uuid[], $3::int[], $4::text[]) AS r(job_id, score, reason)
     ON CONFLICT (user_id, job_id) DO NOTHING
     RETURNING job_id::text, score`,
    [userId, sorted.map((r) => r.id), sorted.map((r) => r.score), sorted.map((r) => r.reason)]
  );
  return rows;
}

/** Jobs scored for this user since UTC midnight: their background allowance used today. */
async function scoredToday(userId: string): Promise<number> {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM user_job_scores
     WHERE user_id = $1 AND scored_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    [userId]
  );
  return rows[0].n;
}

/**
 * Scores one user's new jobs; returns how many were stored, and sends one push listing the new ones at or above
 * min_score when the user turned push on.
 */
async function matchUser(
  model: ModelClient, userId: string, account: Account, profile: Profile, log: FastifyBaseLogger
): Promise<number> {
  if (!entitlementsFor(account.plan).includes('ai_evaluate') || profile.target_roles.length === 0) return 0;
  const budget = Math.min(maxPerUser(), dailyPerUser() - (await scoredToday(userId)));
  if (budget <= 0) return 0;
  const jobs = await candidates(userId, profile, budget);
  // The model sees what describes the candidate: not the digest, push and location settings, and not pay, which it cannot score.
  const {
    min_score: _m, digest_enabled: _d, push_enabled: _p, open_to: _o, current_ctc_lpa: _c, expected_ctc_lpa: _e, ...candidate
  } = profile;
  const stored: { job_id: string; score: number }[] = [];
  for (let i = 0; i < jobs.length; i += BATCH) {
    // The cron is never a paid manual action: it stops once the global AI budget is spent.
    if (await aiPaused(false, log)) break;
    // Unbilled: the allowance above is counted from stored scores, so a failed store costs the user nothing.
    const out = await evaluateJobs(model, { userId, account }, candidate, jobs.slice(i, i + BATCH), log, false);
    if (!out.ok) break; // the model is down: the rest waits for the next run
    stored.push(...(await storeScores(userId, out.parsed)));
  }
  const minScore = profile.min_score ?? DEFAULT_MIN_SCORE;
  const byId = new Map(jobs.map((j) => [j.id.toLowerCase(), j]));
  const fresh = stored.filter((s) => s.score >= minScore)
    .map((s) => ({ company: byId.get(s.job_id)?.company ?? '', title: byId.get(s.job_id)?.title ?? '', score: s.score }));
  if (profile.push_enabled && fresh.length) await pushToUser(userId, matchPushText(fresh, minScore), matchesUrl(), log);
  return stored.length;
}

/** Drops scores past SCORE_RETENTION: candidates() only looks back days, so an old score is never needed again. */
async function pruneScores(log: FastifyBaseLogger): Promise<void> {
  const { rowCount } = await pool.query(`DELETE FROM user_job_scores WHERE scored_at < now() - INTERVAL '${SCORE_RETENTION}'`);
  if (rowCount) log.info({ pruned: rowCount }, 'Old match scores pruned');
}

/** One pass over every paid user with a profile, CONCURRENCY users at a time. */
export async function runMatching(model: ModelClient, log: FastifyBaseLogger) {
  const { rows } = await pool.query(
    `SELECT p.user_id, p.profile FROM user_profiles p JOIN users u ON u.id = p.user_id
     WHERE u.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = p.user_id AND s.status <> 'created')
     ORDER BY p.updated_at`
  );
  let users = 0, scored = 0, skipped = 0;
  const queue = [...rows];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      try {
        // Free or lapsed accounts are not counted at all.
        const account = await accountFor(row.user_id);
        if (account.plan === 'free') continue;
        users++;
        const n = await matchUser(model, row.user_id, account, row.profile, log);
        scored += n;
        if (n === 0) skipped++;
      } catch (err) {
        skipped++;
        log.error({ err, userId: row.user_id }, 'Matching failed for a user');
      }
    }
  }));
  if (users) log.info({ users, scored, skipped }, 'Matching run finished');
  await pruneScores(log).catch((err) => log.warn({ err }, 'Pruning old match scores failed'));
  await pruneDocuments(log).catch((err) => log.warn({ err }, 'Pruning old documents failed'));
  return { users, scored, skipped };
}

export async function matchingRoutes(app: FastifyInstance, opts: { model?: ModelClient } = {}) {
  const model = opts.model ?? geminiClient();

  app.get('/v1/matches', async (request, reply) => {
    const user = await requireUser(request);
    const q = request.query as { limit?: string; before?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 100);
    const before = q.before ? new Date(q.before) : null;
    if (before && Number.isNaN(before.getTime())) throw new SaasError(400, 'invalid_input', '`before` must be an ISO date.');
    const { rows } = await pool.query(
      `SELECT ${JOB_ITEM_COLUMNS}, s.score, s.reason, s.scored_at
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
      matches: rows.map(({ score, reason, scored_at, ...job }) => ({ job, score, reason, scored_at })),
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
  });
}
