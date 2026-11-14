import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Client } from 'pg';
import { exactPruneCondition, hardFilters, keywordQuery } from './matching.js';
import { skillParts, skillSpellings } from './matchscore.js';
import { depthCap, finalScore, rankBatch, rankCandidates, stageBatch, trimStored, type Depth, type Queryable } from './rank-store.js';
import type { Profile } from './profile.js';

/**
 * The scoring half of stored ranking (rank-store.ts has the contract). One function, two modes, both walking jobs in
 * (created_at, id) order from a cursor in batches of RANK_BATCH:
 *   build:       a whole corpus pass for a NEW version; progress and the cursor go to user_rank_state each batch (so a crash
 *                resumes), and at the end the version is swapped in and the old rows deleted.
 *   incremental: only jobs after the cursor, into the SERVED version, bounded by maxRows/maxMs.
 * Columns only: a batch is scored in JS on title/skills/years/seniority first (the base gate), and job_embeddings is read
 * only for the rows that cleared the floor, never joined for the whole corpus.
 */
export interface RankBuildData {
  userId: string; profile: Profile; databaseUrl: string;
  mode: 'build' | 'incremental';
  /** 'full' scans every job in scope (Pro); 'candidates' only the newest skill-overlap and title matches (Free, Plus). Default full. */
  depth?: Depth;
  hash: string;           // user_rank_state.profile_hash this run is for (a build stops when it changes)
  version: number;        // the version written: a new one for a build, the served one for incremental
  floor: number;          // lowest base score stored
  profileVec: string | null;
  cursor: { ts: string; id: string } | null; // null: from the start
  /** Jobs this fresh (seconds) are left for a later pass, so a long seeder transaction's rows are not skipped. */
  lagS?: number;
  maxRows?: number; maxMs?: number;
  /** An extra-country build (user_rank_country.id): scored in place under `version` (= -id), progress and the finish go to that row, no swap. */
  extra?: number;
}
export type RankWorkerMessage =
  | { type: 'progress'; scanned: number; total_estimate: number | null }
  | { type: 'done'; scanned: number; stored: number; swapped: boolean }
  | { type: 'error'; error: string };

export class Superseded extends Error { constructor() { super('superseded'); } }

/** What a 'candidates' run may score: a fixed id list (a build), or the skill/title match itself (incremental: few rows after the cursor, so no pool is needed). */
export type Restrict = { ids: string[] } | 'incremental' | null;

/** The skill-overlap and title-match conditions of the old Free Rank all (skills array overlap, title full text). */
function candidateConds(profile: Profile, next: (v: unknown) => string): string[] {
  const parts = skillParts(profile.skills ?? []).slice(0, 30);
  const spellings = skillSpellings(parts);
  const titleQuery = keywordQuery([...(profile.target_roles ?? []), ...parts]);
  const conds: string[] = [];
  if (spellings.length) conds.push(`j.skills && ${next(spellings)}::text[]`);
  if (titleQuery) conds.push(`to_tsvector('english', coalesce(j.title, '')) @@ websearch_to_tsquery('english', ${next(titleQuery)})`);
  return conds;
}

/** The batch's WHERE (the profile's hard filters, hidden jobs and too-fresh jobs left out, the provable prune, the cursor) and its parameters. */
export function batchWhere(profile: Profile, userId: string, floor: number, cursor: RankBuildData['cursor'], upper: string, restrict: Restrict = null) {
  const params: unknown[] = [userId];
  const next = (v: unknown) => `$${params.push(v)}`;
  let where = `${hardFilters(profile, next)} AND j.hidden_reason IS NULL AND j.created_at <= ${next(upper)}::timestamptz`;
  // Prune against the FLOOR (exactPruneCondition's bar is min_score less the margin, so ask it for floor + margin).
  const prune = exactPruneCondition({ ...profile, min_score: floor + 10 }, next);
  if (prune.pruned) where += ` AND ${prune.whereClause}`;
  if (restrict === 'incremental') { const c = candidateConds(profile, next); if (c.length) where += ` AND (${c.join(' OR ')})`; }
  else if (restrict) where += ` AND j.id = ANY(${next(restrict.ids)}::uuid[])`;
  // created_at >= first so the created_at index bounds the scan; the row comparison then settles ties on id.
  if (cursor) where += ` AND j.created_at >= ${next(cursor.ts)}::timestamptz AND (j.created_at, j.id) > (${next(cursor.ts)}::timestamptz, ${next(cursor.id)}::uuid)`;
  return { where, params, next };
}

/** The 'candidates' pool of a build: the newest RANK_CANDIDATES skill-overlap jobs plus the newest RANK_CANDIDATES title matches in scope (the newest overall when the profile has neither). */
export async function candidateIds(q: Queryable, profile: Profile, upper: string, depth: Depth = 'candidates'): Promise<string[]> {
  const params: unknown[] = [];
  const next = (v: unknown) => `$${params.push(v)}`;
  const where = `${hardFilters(profile, next)} AND j.hidden_reason IS NULL AND j.created_at <= ${next(upper)}::timestamptz`;
  const n = depth === 'basic' ? Math.ceil(rankCandidates() / 5) : rankCandidates();
  const conds = candidateConds(profile, next);
  const pools = (conds.length ? conds : ['TRUE']).map((c) => `(SELECT j.id FROM jobs j WHERE ${where} AND ${c} ORDER BY j.created_at DESC LIMIT ${n})`);
  return (await q.query(pools.join(' UNION '), params)).rows.map((r) => r.id as string);
}
const FROM = `FROM jobs j LEFT JOIN user_job_scores s ON s.user_id = $1 AND s.job_id = j.id`;

export async function runRankScoring(
  q: Queryable, data: RankBuildData, onProgress?: (scanned: number, total: number | null) => void
): Promise<{ scanned: number; stored: number; swapped: boolean }> {
  const { userId, profile, mode, hash, version, floor, profileVec } = data;
  const limit = rankBatch(), lagS = data.lagS ?? 120, max = depthCap(data.depth ?? 'full');
  const t0 = Date.now();
  // One upper bound for the whole run (a job newer than it waits for the next pass), so "scanned to here" is exact.
  const upper: string = (await q.query(`SELECT (now() - make_interval(secs => $1::int))::text AS up`, [lagS])).rows[0].up;
  let complete = false;
  let cursor = data.cursor, scanned = 0, stored = 0, sinceTrim = 0, total: number | null = null;

  // 'candidates': a build fixes its pool once; an incremental pass matches skills/title itself (few rows after the cursor).
  const restrict: Restrict = (data.depth ?? 'full') === 'full' ? null : mode === 'build' ? { ids: await candidateIds(q, profile, upper, data.depth) } : 'incremental';

  if (mode === 'build') {
    if (restrict && restrict !== 'incremental') total = restrict.ids.length; // exact
    else try {
      const { where, params } = batchWhere(profile, userId, floor, null, upper);
      const plan = await q.query(`EXPLAIN (FORMAT JSON) SELECT 1 ${FROM} WHERE ${where}`, params);
      const n = plan.rows?.[0]?.['QUERY PLAN']?.[0]?.Plan?.['Plan Rows'];
      if (typeof n === 'number' && Number.isFinite(n)) total = Math.round(n);
    } catch { /* an estimate only */ }
    await (data.extra
      ? q.query('UPDATE user_rank_country SET total_estimate = $2 WHERE id = $1', [data.extra, total])
      : q.query('UPDATE user_rank_state SET total_estimate = $2 WHERE user_id = $1', [userId, total]));
    onProgress?.(0, total);
  }

  /** Moves the cursor (and counts rows in a build); no row updated means the build was superseded or the profile changed. */
  const advance = (ts: string, id: string, n: number) => data.extra
    ? q.query(`UPDATE user_rank_country SET scanned = scanned + $2 WHERE id = $1 AND state = 'building' AND profile_hash = $3`, [data.extra, n, hash])
    : mode === 'build'
    ? q.query(
        `UPDATE user_rank_state SET scanned = scanned + $2, scored_through = $3::timestamptz, scored_through_id = $4::uuid, updated_at = now()
         WHERE user_id = $1 AND profile_hash = $5 AND build_version = $6 AND state = 'building'`, [userId, n, ts, id, hash, version])
    : q.query(
        `UPDATE user_rank_state SET scored_through = $3::timestamptz, scored_through_id = $4::uuid, updated_at = now()
         WHERE user_id = $1 AND state = 'ready' AND version = $2 AND profile_hash = built_hash`, [userId, version, ts, id]);

  while (true) {
    const { where, params, next } = batchWhere(profile, userId, floor, cursor, upper, restrict);
    const { rows } = await q.query(
      `SELECT j.id, j.title, j.skills, j.yoe_min, j.yoe_max, j.seniority, j.created_at::text AS ca ${FROM}
       WHERE ${where} ORDER BY j.created_at, j.id LIMIT ${next(limit)}`, params
    );
    if (rows.length === 0) { complete = true; break; }
    scanned += rows.length;

    // Base gate in JS first; embeddings only for the survivors.
    const { survivors, base } = stageBatch(profile, rows, floor);
    let sims = new Map<string, number>();
    if (profileVec && survivors.length) {
      const e = await q.query(
        `SELECT job_id, 1 - (embedding <=> $1::vector) AS sim FROM job_embeddings WHERE job_id = ANY($2::uuid[])`, [profileVec, survivors.map((r) => r.id)]
      );
      sims = new Map(e.rows.map((r) => [r.job_id as string, Number(r.sim)]));
    }
    if (survivors.length) {
      const out = survivors.map((r) => ({ id: r.id, ...finalScore(profile, r, sims.get(r.id) ?? null, !!profileVec) }));
      await q.query(
        `INSERT INTO user_rank_scores (user_id, job_id, version, base, sim, score)
         SELECT $1, t.job_id, $2, t.base, t.sim, t.score FROM unnest($3::uuid[], $4::int[], $5::float4[], $6::int[]) AS t(job_id, base, sim, score)
         ON CONFLICT (user_id, version, job_id) DO UPDATE SET base = EXCLUDED.base, sim = EXCLUDED.sim, score = EXCLUDED.score`,
        [userId, version, out.map((r) => r.id), out.map((r) => base.get(r.id) ?? r.base), out.map((r) => r.sim), out.map((r) => r.score)]
      );
      stored += out.length; sinceTrim += out.length;
    }
    if (sinceTrim > max) { await trimStored(q, userId, version, max); sinceTrim = 0; }

    const last = rows[rows.length - 1];
    cursor = { ts: last.ca, id: last.id };
    const ok = await advance(cursor.ts, cursor.id, rows.length);
    if (!ok.rowCount) throw new Superseded();
    onProgress?.(scanned, total);

    if (rows.length < limit) { complete = true; break; }
    if (data.maxRows && scanned >= data.maxRows) break;
    if (data.maxMs && Date.now() - t0 > data.maxMs) break;
    await new Promise((r) => setTimeout(r, 20)); // low priority: yield between batches
  }

  // A pass that reached the end has seen every job up to `upper`, matching or not: move the cursor there so the next
  // pass does not rescan the rows that did not match. (Nil id: a row exactly at `upper` is simply read again.)
  if (complete) {
    const ok = await advance(upper, '00000000-0000-0000-0000-000000000000', 0);
    if (!ok.rowCount) throw new Superseded();
  }
  await trimStored(q, userId, version, max);
  let swapped = false;
  if (data.extra) {
    const r = await q.query(
      `UPDATE user_rank_country SET state = 'ready', built_hash = profile_hash, finished_at = now(), attempts = 0, error = NULL
       WHERE id = $1 AND state = 'building' AND profile_hash = $2`, [data.extra, hash]);
    if (!r.rowCount) throw new Superseded();
    return { scanned, stored, swapped: true };
  }
  if (mode === 'build') {
    // Swap: readers move to the new version in one statement; the old rows go afterwards.
    const r = await q.query(
      `UPDATE user_rank_state SET version = build_version, built_hash = profile_hash, state = 'ready', finished_at = now(), attempts = 0, error = NULL, updated_at = now(),
         scored_through = COALESCE(scored_through, $4::timestamptz), scored_through_id = COALESCE(scored_through_id, '00000000-0000-0000-0000-000000000000')
       WHERE user_id = $1 AND profile_hash = $2 AND build_version = $3 AND state = 'building'`, [userId, hash, version, upper]
    );
    if (!r.rowCount) throw new Superseded();
    swapped = true;
    await q.query('DELETE FROM user_rank_scores WHERE user_id = $1 AND version >= 0 AND version <> $2', [userId, version]);
  }
  return { scanned, stored, swapped };
}

if (!isMainThread && parentPort) {
  const data = workerData as RankBuildData;
  (async () => {
    const client = new Client({ connectionString: data.databaseUrl });
    await client.connect();
    try {
      const r = await runRankScoring(client, data, (scanned, total_estimate) => parentPort?.postMessage({ type: 'progress', scanned, total_estimate } satisfies RankWorkerMessage));
      parentPort?.postMessage({ type: 'done', ...r } satisfies RankWorkerMessage);
    } finally {
      await client.end().catch(() => {});
    }
  })().catch((err) => parentPort?.postMessage({ type: 'error', error: err instanceof Superseded ? 'superseded' : String(err?.message ?? err).slice(0, 200) } satisfies RankWorkerMessage));
}
