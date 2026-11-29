import type { FastifyBaseLogger } from 'fastify';
import { pool } from '../db';
import { lagS } from '../saas/rank-build';
import { rankMinGapS } from '../saas/rank-store';
import { LOCAL_USER } from './auth';

/**
 * Self-host only: keeps the stored For you list (user_rank_state / user_rank_scores) current. The hosted API rebuilds it
 * on profile edits and its incremental pass scores only jobs newer than the cursor; a self-host install has no cron, its
 * catalog grows from ~0 to thousands of jobs in its first crawls, and enrichment changes the skills and category of jobs
 * already scored. So whenever active jobs changed (jobs.updated_at, bumped by the jobs trigger only on a real content
 * change: new, re-listed with changes, enriched) after the served build started, the build is queued again:
 * at once when the change is big (RANK_REBUILD_JOBS, default 20, or 10% of the last scan) or the list is small
 * (under SMALL_SCAN jobs scanned: a rebuild is cheap, and a fresh install must not wait for its first crawl to show),
 * else no sooner than the existing RANK_MIN_GAP_S after the last build started. A build leaves out jobs younger than
 * RANK_LAG_S (so a long crawl transaction's rows are not skipped); those count as changed again, so they are picked up
 * by the next rebuild. Self-host lowers that lag to 15 s (hosted keeps 120 s). The served version stays visible meanwhile.
 * Runs at boot, every 60 s, after an enrichment batch (enrich.ts), and when a crawl run finishes (the 60 s check sees it).
 */
const CHECK_MS = 60_000;
const SMALL_SCAN = 500;
const bigChange = () => {
  const n = parseInt(process.env.RANK_REBUILD_JOBS ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 20;
};

export interface RankFreshness { changed: number; queued: boolean; immediate: boolean }

export async function refreshRankIfStale(userId: string = LOCAL_USER.id): Promise<RankFreshness> {
  const { rows } = await pool.query(
    `SELECT s.state, s.version, s.scanned, s.started_at IS NOT NULL AS built,
            (SELECT COUNT(*)::int FROM jobs j WHERE j.status = 'active' AND j.updated_at > s.started_at - make_interval(secs => $2)) AS changed
     FROM user_rank_state s WHERE s.user_id = $1`, [userId, lagS()]);
  const s = rows[0];
  if (!s || s.version === 0 || s.state !== 'ready' || !s.built || !s.changed) return { changed: s?.changed ?? 0, queued: false, immediate: false };
  const immediate = s.scanned < SMALL_SCAN || s.changed >= Math.max(bigChange(), Math.ceil((s.scanned as number) * 0.1));
  const r = await pool.query(
    `UPDATE user_rank_state SET state = 'queued', attempts = 0, error = NULL, updated_at = now(),
       run_after = CASE WHEN $2 THEN now() ELSE greatest(now(), started_at + make_interval(secs => $3)) END
     WHERE user_id = $1 AND state = 'ready'`, [userId, immediate, rankMinGapS()]);
  return { changed: s.changed, queued: (r.rowCount ?? 0) > 0, immediate };
}

let timer: NodeJS.Timeout | null = null;

/** bootSelfhost: check at boot (jobs crawled while the API was down) and every CHECK_MS after. */
export function startRankFreshness(log: FastifyBaseLogger) {
  if (timer) return;
  process.env.RANK_LAG_S ??= '15'; // self-host only (bootSelfhost): a crawled job is ranked within seconds, not two minutes
  const check = () => void refreshRankIfStale()
    .then((r) => { if (r.queued) log.info(r, 'Self-host: jobs changed since the For you list was built; rebuilding it'); })
    .catch((err) => log.warn({ err: (err as Error).message }, 'Self-host rank freshness check failed'));
  setTimeout(check, 5_000).unref();
  timer = setInterval(check, CHECK_MS);
  timer.unref();
}
