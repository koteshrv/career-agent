import { Worker } from 'node:worker_threads';
import path from 'node:path';
import fs from 'node:fs';
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { redis } from '../redis';
import { withRunLock } from './matching';
import { profileHash, vectorReady } from './embed';
import { countryProfile, floorFor, rankDepth, rankHash, type Queryable } from './rank-store';
import { runRankScoring, Superseded, type RankBuildData, type RankWorkerMessage } from './rank-worker';
import { DEFAULT_MIN_SCORE, getProfile, type Profile } from './profile';

/**
 * Runs the work rank-store.ts queues: ONE user's full build at a time (a pg advisory lock, so a dead process frees it
 * with its connection and nothing can wedge), a cheap incremental pass for active users, and a purge of dead rows.
 * A timer ticks every RANK_TICK_S; each tick does at most one of: a due build, a due incremental pass, a due purge.
 * Started once from index.ts (never in tests, which call runRankTick directly).
 */
const envInt = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
/** Cached candidate pages of this user are stale once their stored list changed (the same counter profile saves and AI scoring bump). */
const bumpCandidates = (userId: string) => redis.incr(`cand:ver:${userId}`).catch(() => undefined);
const RANK_LOCK = 727279; // matching.ts 727275/6, digest 727277, alerts 727278
const incrEveryS = () => envInt('RANK_INCR_EVERY_S', 600);
const activeDays = () => envInt('RANK_ACTIVE_DAYS', 30);
const catchupDays = () => envInt('RANK_CATCHUP_DAYS', 30);
const incrMaxRows = () => envInt('RANK_INCR_MAX_ROWS', 20000);
const incrMaxUsers = () => envInt('RANK_INCR_MAX_USERS', 200);
export const lagS = () => envInt('RANK_LAG_S', 120);
const backoffS = (attempts: number) => Math.min(60 * 2 ** Math.min(attempts, 10), 3600);
const PURGE_EVERY_MS = 6 * 3600_000;

let lastIncr = 0, lastPurge = 0;

/** The profile's embedding as pgvector text when it was made from this profile, else null (as matching.ts profileVector). */
async function currentVec(q: Queryable, userId: string, p: Profile): Promise<string | null> {
  if (!(await vectorReady().catch(() => false))) return null;
  const { rows } = await q.query('SELECT embedding::text AS e, profile_hash AS h FROM profile_embeddings WHERE user_id = $1', [userId]);
  return rows[0]?.h === profileHash(p) ? rows[0].e : null;
}

/** The worker thread, or the same code inline when `inline` (tests, or a worker that cannot start). Resolves when scoring is done. */
export function spawnRankWorker(
  data: RankBuildData, onProgress?: (scanned: number, total: number | null) => void
): Promise<{ scanned: number; stored: number; swapped: boolean }> {
  return new Promise((resolve, reject) => {
    const here = path.resolve(__dirname);
    const candidates = [path.join(here, 'rank-worker.js'), path.resolve(here, '../../dist/saas/rank-worker.js'), path.join(here, 'rank-worker.ts')];
    const workerPath = candidates.find((f) => fs.existsSync(f))!;
    const isTs = workerPath.endsWith('.ts');
    let tsx: string | null = null;
    if (isTs) { try { tsx = require.resolve('tsx'); } catch { tsx = 'tsx'; } }
    const worker = new Worker(workerPath, { workerData: data, execArgv: isTs && tsx ? ['--import', tsx] : process.execArgv });
    worker.on('message', (m: RankWorkerMessage) => {
      if (m.type === 'progress') onProgress?.(m.scanned, m.total_estimate);
      else if (m.type === 'done') resolve({ scanned: m.scanned, stored: m.stored, swapped: m.swapped });
      else if (m.type === 'error') reject(m.error === 'superseded' ? new Superseded() : new Error(m.error));
    });
    worker.on('error', reject);
    worker.on('exit', (code) => { if (code !== 0) reject(new Error(`Worker stopped with exit code ${code}`)); });
  });
}

/** Claims and runs the next due build. Returns false when none was due. `inline` runs the scoring in this thread (tests). */
export async function runNextBuild(log: FastifyBaseLogger | null, opts: { inline?: boolean } = {}): Promise<boolean> {
  // First builds before refreshes, then oldest due. A 'building' row found while holding the lock is a crashed build: resume it.
  const { rows } = await pool.query(
    `SELECT user_id, profile_hash, state, version, build_version, scored_through::text AS ts, scored_through_id AS id, attempts
     FROM user_rank_state WHERE state IN ('queued', 'building', 'failed') AND run_after <= now()
     ORDER BY (version = 0) DESC, run_after LIMIT 1`
  );
  const st = rows[0];
  if (!st) return false;
  const userId = st.user_id as string;
  const profile = await getProfile(userId);
  if (!profile) { await pool.query('DELETE FROM user_rank_state WHERE user_id = $1', [userId]); return true; }
  const hash = await rankHash(pool, userId, profile);
  try {
    let version = st.build_version as number, cursor: RankBuildData['cursor'] = st.state === 'building' && st.ts ? { ts: st.ts, id: st.id } : null;
    if (st.state !== 'building') {
      // A fresh build: new version beside the served one, leftovers of an abandoned build deleted.
      version = st.build_version + 1;
      await pool.query('DELETE FROM user_rank_scores WHERE user_id = $1 AND version >= 0 AND version <> $2', [userId, st.version]);
      await pool.query(
        `UPDATE user_rank_state SET profile_hash = $2, state = 'building', build_version = $3, scanned = 0, total_estimate = NULL, started_at = now(),
           scored_through = NULL, scored_through_id = NULL, error = NULL, updated_at = now() WHERE user_id = $1`, [userId, hash, version]
      );
    }
    const data: RankBuildData = {
      userId, profile, databaseUrl: config.databaseUrl, mode: 'build', hash, version, depth: await rankDepth(userId),
      floor: floorFor(profile.min_score ?? DEFAULT_MIN_SCORE), profileVec: await currentVec(pool, userId, profile), cursor, lagS: lagS(),
    };
    const t0 = Date.now();
    const r = opts.inline ? await runRankScoring(pool, data) : await spawnRankWorker(data);
    await bumpCandidates(userId);
    log?.info({ userId, scanned: r.scanned, stored: r.stored, ms: Date.now() - t0 }, 'Rank store built');
  } catch (err) {
    if (err instanceof Superseded) return true; // the profile changed under it: it is queued again already
    const attempts = (st.attempts as number) + 1;
    log?.warn({ userId, attempts, err: (err as Error)?.message?.slice(0, 200) }, 'Rank store build failed');
    await pool.query(
      `UPDATE user_rank_state SET state = 'failed', attempts = $2, error = 'build_failed', run_after = now() + make_interval(secs => $3), updated_at = now()
       WHERE user_id = $1 AND state = 'building'`, [userId, attempts, backoffS(attempts)]
    ).catch(() => undefined);
  }
  return true;
}

/**
 * Claims and runs the next due extra-country build (one per tick, after the base builds). The country's rows are scored with
 * the profile's rules under that country (countryProfile) into version -id. A changed profile starts over (rows deleted, not
 * served); a same-profile refresh keeps serving and only adds and updates.
 */
export async function runNextCountry(log: FastifyBaseLogger | null, opts: { inline?: boolean } = {}): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT c.* FROM user_rank_country c JOIN user_rank_state s ON s.user_id = c.user_id AND s.version > 0
     WHERE c.state IN ('queued', 'building', 'failed') AND c.run_after <= now() ORDER BY c.run_after LIMIT 1`
  );
  const c = rows[0];
  if (!c) return false;
  const userId = c.user_id as string;
  const profile = await getProfile(userId);
  if (!profile) { await pool.query('DELETE FROM user_rank_country WHERE id = $1', [c.id]); return true; }
  const hash = await rankHash(pool, userId, profile);
  const version = -Number(c.id);
  try {
    if (c.built_hash && c.built_hash !== hash) await pool.query('DELETE FROM user_rank_scores WHERE user_id = $1 AND version = $2', [userId, version]);
    await pool.query(
      `UPDATE user_rank_country SET state = 'building', profile_hash = $2, built_hash = CASE WHEN built_hash = $2 THEN built_hash END,
         scanned = 0, total_estimate = NULL, started_at = now(), error = NULL WHERE id = $1`, [c.id, hash]
    );
    const data: RankBuildData = {
      userId, profile: countryProfile(profile, c.country), databaseUrl: config.databaseUrl, mode: 'build', hash, version, depth: await rankDepth(userId),
      floor: floorFor(profile.min_score ?? DEFAULT_MIN_SCORE), profileVec: await currentVec(pool, userId, profile), cursor: null, lagS: lagS(), extra: Number(c.id),
    };
    const t0 = Date.now();
    const r = opts.inline ? await runRankScoring(pool, data) : await spawnRankWorker(data);
    await bumpCandidates(userId);
    log?.info({ userId, country: c.country, scanned: r.scanned, stored: r.stored, ms: Date.now() - t0 }, 'Rank store built for an extra country');
  } catch (err) {
    if (err instanceof Superseded) return true;
    const attempts = (c.attempts as number) + 1;
    log?.warn({ userId, country: c.country, attempts, err: (err as Error)?.message?.slice(0, 200) }, 'Extra-country rank build failed');
    await pool.query(
      `UPDATE user_rank_country SET state = 'failed', attempts = $2, error = 'build_failed', run_after = now() + make_interval(secs => $3) WHERE id = $1 AND state = 'building'`,
      [c.id, attempts, backoffS(attempts)]
    ).catch(() => undefined);
  }
  return true;
}

/** Scores jobs newer than each active user's cursor into their served version. Bounded per user and per pass. */
export async function runIncremental(log: FastifyBaseLogger | null): Promise<{ users: number; scanned: number }> {
  const { rows } = await pool.query(
    `SELECT user_id, version, profile_hash, greatest(scored_through, now() - make_interval(days => $2))::text AS ts,
            CASE WHEN scored_through >= now() - make_interval(days => $2) THEN scored_through_id END AS id
     FROM user_rank_state
     WHERE state = 'ready' AND version > 0 AND profile_hash = built_hash AND scored_through IS NOT NULL
       AND last_seen_at > now() - make_interval(days => $1)
     ORDER BY scored_through LIMIT $3`, [activeDays(), catchupDays(), incrMaxUsers()]
  );
  let users = 0, scanned = 0;
  for (const st of rows) {
    const profile = await getProfile(st.user_id);
    if (!profile) continue;
    try {
      const r = await runRankScoring(pool, {
        userId: st.user_id, profile, databaseUrl: config.databaseUrl, mode: 'incremental', hash: st.profile_hash, version: st.version, depth: await rankDepth(st.user_id),
        floor: floorFor(profile.min_score ?? DEFAULT_MIN_SCORE), profileVec: await currentVec(pool, st.user_id, profile),
        cursor: st.id ? { ts: st.ts, id: st.id } : { ts: st.ts, id: '00000000-0000-0000-0000-000000000000' },
        lagS: lagS(), maxRows: incrMaxRows(), maxMs: 20_000,
      });
      users++; scanned += r.scanned;
      if (r.stored > 0) await bumpCandidates(st.user_id);
    } catch (err) {
      if (!(err instanceof Superseded)) log?.warn({ userId: st.user_id, err: (err as Error)?.message?.slice(0, 200) }, 'Rank incremental failed');
    }
  }
  return { users, scanned };
}

/** Rows of jobs that are no longer listed (closed, flagged), and of versions that are not served. Deleted jobs cascade. */
export async function purgeDead(): Promise<number> {
  const a = await pool.query(
    `DELETE FROM user_rank_scores r USING jobs j WHERE j.id = r.job_id AND (j.status <> 'active' OR j.is_flagged OR j.hidden_reason IS NOT NULL)`
  );
  const b = await pool.query(
    `DELETE FROM user_rank_scores r USING user_rank_state s WHERE s.user_id = r.user_id AND r.version >= 0 AND r.version <> s.version AND s.state <> 'building'`
  );
  return (a.rowCount ?? 0) + (b.rowCount ?? 0);
}

/** One scheduler tick under the global lock: a due build, else a due incremental pass, else a due purge. Returns what it did. */
export async function runRankTick(log: FastifyBaseLogger | null, opts: { inline?: boolean } = {}): Promise<'build' | 'incremental' | 'purge' | 'idle' | 'locked'> {
  const out = await withRunLock(RANK_LOCK, async () => {
    if (await runNextBuild(log, opts) || await runNextCountry(log, opts)) return 'build' as const;
    if (Date.now() - lastIncr >= incrEveryS() * 1000) { lastIncr = Date.now(); await runIncremental(log); return 'incremental' as const; }
    if (Date.now() - lastPurge >= PURGE_EVERY_MS) { lastPurge = Date.now(); await purgeDead(); return 'purge' as const; }
    return 'idle' as const;
  });
  return out ?? 'locked';
}

/** Starts the scheduler (production only). A tick never overlaps the previous one in this process. */
export function startRankScheduler(log: FastifyBaseLogger): void {
  let busy = false;
  const every = Math.max(envInt('RANK_TICK_S', 15), 1) * 1000;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    runRankTick(log).catch((err) => log.warn({ err: (err as Error)?.message }, 'Rank tick failed')).finally(() => { busy = false; });
  }, every);
  timer.unref();
}
