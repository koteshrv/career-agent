import { createHash } from 'node:crypto';
import { pool } from '../db';
import { incrementCounter } from '../redis';
import { SaasError } from './session';
import { profileHash, vectorReady } from './embed';
import { SIM_NEUTRAL, matchScore } from './matchscore';
import { DEFAULT_MIN_SCORE, type Profile } from './profile';
import { getSubscription } from './billing';

/**
 * Stored per-user match scores: the Rank all list is a read of user_rank_scores, not a scan of the corpus.
 *
 * What is stored (migration 0081): per user and version, one row per job whose BASE score (matchScore without the
 * similarity bonus, the gate) is at least floorFor(min_score), capped to the best RANK_STORE_MAX by shown score.
 * Scores do not depend on the request filters (country, workplace, posted_within, company, q): those apply at read time
 * by joining jobs (rankedPage in matching.ts). The AI score (user_job_scores) still overrides the estimate at read time.
 *
 * Lifecycle (user_rank_state): ensureRank() records the profile hash a user's rows must be built for and queues a build
 * (a hash change waits RANK_DEBOUNCE_S so edits batch up); rank-build.ts runs one build at a time in a worker thread,
 * writes rows under a NEW version, then swaps `version` and deletes the old rows, so readers keep the previous list
 * until the new one is complete. After that an incremental pass scores jobs newer than the cursor (scored_through).
 */
const envInt = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
/** Product gate (min_score 70) less RANK_ALL_MARGIN (10) less slack (5): estimates below this are never stored. */
export const rankStoreFloor = () => envInt('RANK_STORE_FLOOR', 55);
export const rankStoreMax = () => Math.max(envInt('RANK_STORE_MAX', 10000), 1);
export const rankDebounceS = () => envInt('RANK_DEBOUNCE_S', 60);
export const rankMinGapS = () => envInt('RANK_MIN_GAP_S', 600);
export const rankDailyEdits = () => envInt('RANK_DAILY_EDITS', 10);
export const rankForceCooldownS = () => envInt('RANK_FORCE_COOLDOWN_S', 600);
/** Plus candidate pool: the newest N skill-overlap jobs plus the newest N title matches (about 5,000 after the union); Free draws a fifth of that. */
export const rankCandidates = () => Math.max(envInt('RANK_CANDIDATES', 3000), 1);
export const rankBatch = () => Math.max(envInt('RANK_BATCH', 5000), 100);
/** Bump when matchScore or the stored columns change meaning, so every stored list rebuilds. */
export const RANK_SCORE_VERSION = 4; // 3: experience range preference (yoe_pref_min/yoe_pref_max); 4: score curve knee 70, ceiling 85
/** How far under min_score an estimate-only row may sit and still be listed (kept equal to RANK_ALL_MARGIN in matching.ts). */
const MARGIN = 10;
const bar = (minScore: number) => Math.max(minScore - MARGIN, 0);

/** How much of the corpus a user's build scans: Pro every job in scope ('full'), Plus the best 5,000 skill/title candidates ('candidates'), Free the best 1,000 ('basic'). */
export type Depth = 'full' | 'candidates' | 'basic';
export const depthOf = (plan: string): Depth => (plan === 'pro' ? 'full' : plan === 'plus' ? 'candidates' : 'basic');
/** The best jobs kept per plan: Free 1,000, Plus 5,000, Pro every job (up to the storage cap). */
export const depthCap = (d: Depth): number => (d === 'full' ? rankStoreMax() : Math.min(d === 'candidates' ? 5000 : 1000, rankStoreMax()));
export const rankDepth = async (userId: string): Promise<Depth> => depthOf((await getSubscription(userId)).plan);

/** The lowest base score worth storing for this profile: the env floor, or lower when min_score's own bar is lower. */
export const floorFor = (minScore: number, floor = rankStoreFloor()) => Math.min(floor, bar(minScore));

const norm = (xs: string[] | undefined) => [...new Set((xs ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))].sort();

/**
 * Everything that changes WHICH jobs are scored or HOW: skills (order matters past matchScore's first 40), roles, years,
 * the hard filters the profile carries (excludes, work mode, open_to, cities, country), the storage floor and whether
 * the scan depth (full for Pro, candidates for Free and Plus: a plan change rebuilds) and whether
 * the similarity bonus was available (vecTag 'n' = none, else the hash of the current profile embedding, so a resume-text edit that re-embeds also rescores). Headline, summary, pay, notice, digest
 * and alert settings are not in it, so editing them never triggers a rebuild.
 */
export function scoreHash(p: Profile, vecTag: string, floor = rankStoreFloor(), depth: Depth = 'full'): string {
  const f = {
    v: RANK_SCORE_VERSION,
    skills: (p.skills ?? []).map((s) => s.trim().toLowerCase()),
    roles: norm(p.target_roles),
    excludes: norm(p.excludes),
    cities: norm(p.preferred_cities),
    work_mode: p.work_mode ?? null,
    country: p.country ?? null,
    yoe: p.total_yoe ?? (p.fresher ? 0 : null),
    yoe_pref_min: p.yoe_pref_min ?? null,
    yoe_pref_max: p.yoe_pref_max ?? null,
    open_to: p.open_to ? { india: !!p.open_to.india, remote: p.open_to.remote, relocate: norm(p.open_to.relocate_countries) } : null,
    floor: floorFor(p.min_score ?? DEFAULT_MIN_SCORE, floor),
    vec: vecTag,
    depth,
  };
  return createHash('sha256').update(JSON.stringify(f)).digest('hex').slice(0, 32);
}

type RowJob = { title: string; skills: string[] | null; yoe_min: number | null; yoe_max: number | null; seniority: string | null };
const jobOf = (r: RowJob) => ({ title: r.title, skills: r.skills ?? [], yoe_min: r.yoe_min, yoe_max: r.yoe_max, seniority: r.seniority });

/** The gate score (no similarity). A row scoring under the floor is never stored. */
export const baseScore = (p: Profile, r: RowJob) => matchScore(p, jobOf(r), null).match;

/**
 * The stored values for a row that cleared the floor. A job without an embedding takes SIM_NEUTRAL when the profile has
 * a vector (so fresh un-embedded jobs are not buried) and stores sim NULL; without a vector there is no bonus at all.
 */
export function finalScore(p: Profile, r: RowJob, rawSim: number | null, hasVec: boolean): { base: number; sim: number | null; score: number } {
  const sim = rawSim ?? (hasVec ? SIM_NEUTRAL : null);
  return { base: baseScore(p, r), sim: rawSim, score: matchScore(p, jobOf(r), sim).match };
}

/** Rows to store from a scanned batch: the base gate first (so embeddings are only needed for survivors), then the final score. */
export function stageBatch<T extends RowJob & { id: string }>(
  p: Profile, rows: T[], floor: number
): { survivors: T[]; base: Map<string, number> } {
  const base = new Map<string, number>();
  const survivors: T[] = [];
  for (const r of rows) {
    const b = baseScore(p, r);
    if (b >= floor && b > 0) { base.set(r.id, b); survivors.push(r); }
  }
  return { survivors, base };
}

export interface StoredRow { job_id: string; base: number; sim: number | null; score: number }
/** The best `max` rows by shown score (job id breaks ties), the same order the SQL trim keeps. */
export const trimRows = (rows: StoredRow[], max: number): StoredRow[] =>
  [...rows].sort((a, b) => b.score - a.score || (a.job_id < b.job_id ? -1 : 1)).slice(0, max);

/** The read gate for one row, mirrored in SQL by rankedPage: an AI score needs min_score, an estimate needs the margin bar. */
export function readGate(row: { base: number | null; score: number | null }, ai: number | null, minScore: number, margin = MARGIN): number | null {
  if (ai != null) return ai >= minScore && ai > 0 ? ai : null;
  if (row.base == null || row.score == null) return null;
  return row.base >= Math.max(minScore - margin, 0) && row.score > 0 ? row.score : null;
}

export interface Queryable { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> }

/** The cap, in SQL: keeps the best `max` rows of one version, the same order trimRows keeps. */
export async function trimStored(q: Queryable, userId: string, version: number, max = rankStoreMax()): Promise<void> {
  await q.query(
    `DELETE FROM user_rank_scores WHERE user_id = $1 AND version = $2 AND job_id IN (
       SELECT job_id FROM user_rank_scores WHERE user_id = $1 AND version = $2 ORDER BY score DESC, job_id OFFSET $3)`,
    [userId, version, max]
  );
}

/** The hash this profile's rows must carry now, with 'v' when its embedding is current. */
export async function rankHash(q: Queryable, userId: string, p: Profile): Promise<string> {
  let tag = 'n';
  if (await vectorReady().catch(() => false)) {
    const { rows } = await q.query('SELECT profile_hash FROM profile_embeddings WHERE user_id = $1', [userId]);
    if (rows[0]?.profile_hash === profileHash(p)) tag = `v:${rows[0].profile_hash}`;
  }
  return scoreHash(p, tag, undefined, await rankDepth(userId));
}

export interface RankState {
  state: 'idle' | 'queued' | 'building' | 'ready' | 'failed';
  version: number; // served version, 0 = nothing to serve yet
  scanned: number; total_estimate: number | null;
  started_at: Date | null; finished_at: Date | null;
  depth: Depth; // how this user's list is built now (follows the plan)
  refreshing: boolean; // a newer profile is being scored while `version` is served
  error: string | null;
}

export async function readRankState(q: Queryable, userId: string): Promise<RankState | null> {
  const { rows } = await q.query(
    `SELECT state, version, scanned, total_estimate, started_at, finished_at, error, profile_hash, built_hash FROM user_rank_state WHERE user_id = $1`, [userId]
  );
  const r = rows[0];
  if (!r) return null;
  return {
    state: r.state, version: r.version, scanned: r.scanned, total_estimate: r.total_estimate, started_at: r.started_at, finished_at: r.finished_at,
    // Self-host also rebuilds a same-profile list when its jobs changed (src/selfhost/rankFresh.ts): that is a refresh too.
    depth: await rankDepth(userId), error: r.error,
    refreshing: r.version > 0 && (r.profile_hash !== r.built_hash || (process.env.SELFHOST === '1' && (r.state === 'queued' || r.state === 'building'))),
  };
}

/**
 * Makes sure this user's rows are, or will be, built for their current profile. Idempotent and cheap (one hash, one or
 * two small statements), so any endpoint may call it: no state yet queues the first build at once; a changed hash
 * re-queues it after the debounce (the previous version keeps being served); `force` re-queues it at once, at most once
 * per RANK_FORCE_COOLDOWN_S. Also stamps last_seen_at (hourly) so the incremental pass knows who is active.
 */
export async function ensureRank(userId: string, p: Profile, opts: { force?: boolean } = {}): Promise<RankState> {
  const hash = await rankHash(pool, userId, p);
  // A changed profile re-queues a build, but never sooner than rankMinGapS after the last one started, and after
  // rankDailyEdits changes in a day, an hour apart. Edits in between fold into the one queued build.
  let gap = 0;
  const cur = (await pool.query('SELECT profile_hash, version FROM user_rank_state WHERE user_id = $1', [userId])).rows[0];
  if (cur && cur.version > 0 && cur.profile_hash !== hash) {
    const n = await incrementCounter(`${userId}:${new Date().toISOString().slice(0, 10)}`, 86400, 'rank-edits').catch(() => 0);
    gap = n > rankDailyEdits() ? 3600 : rankMinGapS();
  }
  const debounce = rankDebounceS();
  const { rows } = await pool.query(
    `INSERT INTO user_rank_state (user_id, profile_hash, state, run_after) VALUES ($1, $2, 'queued', now())
     ON CONFLICT (user_id) DO UPDATE SET
       state = CASE WHEN user_rank_state.profile_hash IS DISTINCT FROM EXCLUDED.profile_hash THEN 'queued' ELSE user_rank_state.state END,
       run_after = CASE WHEN user_rank_state.profile_hash IS DISTINCT FROM EXCLUDED.profile_hash
                        THEN GREATEST(now() + CASE WHEN user_rank_state.version > 0 THEN make_interval(secs => $3) ELSE interval '0' END,
                                      COALESCE(user_rank_state.started_at, 'epoch') + make_interval(secs => $5))
                        ELSE user_rank_state.run_after END,
       attempts = CASE WHEN user_rank_state.profile_hash IS DISTINCT FROM EXCLUDED.profile_hash THEN 0 ELSE user_rank_state.attempts END,
       error = CASE WHEN user_rank_state.profile_hash IS DISTINCT FROM EXCLUDED.profile_hash THEN NULL ELSE user_rank_state.error END,
       profile_hash = EXCLUDED.profile_hash,
       last_seen_at = CASE WHEN user_rank_state.last_seen_at < now() - interval '1 hour' THEN now() ELSE user_rank_state.last_seen_at END
     RETURNING forced_at, (forced_at IS NULL OR forced_at < now() - make_interval(secs => $4)) AS can_force`,
    [userId, hash, debounce, rankForceCooldownS(), gap]
  );
  if (opts.force) {
    if (!rows[0].can_force) throw new SaasError(429, 'rate_limited', 'Ranking was refreshed a moment ago. Try again in a few minutes.', rankForceCooldownS());
    await pool.query(
      `UPDATE user_rank_state SET state = 'queued', run_after = now(), attempts = 0, error = NULL, forced_at = now() WHERE user_id = $1 AND state <> 'building'`, [userId]
    );
  }
  return (await readRankState(pool, userId))!;
}

/** The status the web polls (POST/GET /v1/matches/rank-all[/status]); `state` keeps the old idle|running|ready words. */
export function statusBody(st: RankState | null, ranked: number | null = null) {
  const served = !!st && st.version > 0;
  const phase = !st ? 'none' : served ? (st.refreshing && st.state !== 'ready' ? 'refreshing' : 'ready') : st.state;
  const state = served ? 'ready' : st && (st.state === 'queued' || st.state === 'building') ? 'running' : 'idle';
  const progress = st && (st.state === 'queued' || st.state === 'building') ? { scanned: st.scanned, total_estimate: st.total_estimate } : null;
  return {
    state, phase, mode: 'exact' as const, ready: served, refreshing: phase === 'refreshing',
    started_at: st?.started_at ? new Date(st.started_at).toISOString() : null,
    finished_at: st?.finished_at ? new Date(st.finished_at).toISOString() : null,
    ranked, depth: depthCap((st?.depth ?? 'full') as Depth), scan: (st?.depth ?? 'full') as Depth, progress,
    ...(st?.state === 'failed' ? { error: st.error ?? 'build_failed' } : {}),
  };
}

// ---- Extra countries: ranking one country outside the profile's own scope, on demand (migration 0083) ----
const REFRESH_AFTER_S = 86400;

/** Whether the profile's own stored list covers jobs in `country`: open_to's India and relocation countries, else the profile's country. A profile with no country stores the best 10,000 worldwide, which covers no single country in full. */
export function inScope(p: Profile, country: string): boolean {
  if (p.open_to) return (p.open_to.india && country === 'IN') || p.open_to.relocate_countries.includes(country);
  return p.country === country;
}
/** The profile as scored for an extra country: that country replaces country/open_to, and the home cities (which belong to the home country) are dropped. */
export const countryProfile = (p: Profile, country: string): Profile => ({ ...p, country, open_to: undefined, preferred_cities: [] });

export interface CountryRank {
  code: string; state: 'ready' | 'running' | 'limit' | 'unavailable';
  version: number; // negative while served, 0 when not
  ranked: number | null; progress: { scanned: number; total_estimate: number | null } | null;
}

/**
 * The extra-country list for this request: queues its build when none exists (Pro only, no other limit; `limit` is the
 * answer to every other plan), or a rebuild when the profile changed or the rows are a day old (served meanwhile when the hash still matches).
 */
export async function ensureCountryRank(userId: string, p: Profile, country: string, pro: boolean): Promise<CountryRank> {
  const hash = await rankHash(pool, userId, p);
  let row = (await pool.query('SELECT * FROM user_rank_country WHERE user_id = $1 AND country = $2', [userId, country])).rows[0];
  if (!row) {
    if (!pro) return { code: country, state: 'limit', version: 0, ranked: null, progress: null };
    row = (await pool.query(
      `INSERT INTO user_rank_country (user_id, country) VALUES ($1, $2) ON CONFLICT (user_id, country) DO UPDATE SET country = EXCLUDED.country RETURNING *`, [userId, country])).rows[0];
  } else if (row.state !== 'queued' && row.state !== 'building' && (row.built_hash !== hash || !row.finished_at || Date.now() - new Date(row.finished_at).getTime() > REFRESH_AFTER_S * 1000)) {
    if (row.state === 'failed' && new Date(row.run_after).getTime() > Date.now()) { /* backing off */ }
    else row = (await pool.query(`UPDATE user_rank_country SET state = 'queued', run_after = now(), attempts = 0, error = NULL WHERE id = $1 RETURNING *`, [row.id])).rows[0];
  }
  const served = row.built_hash === hash;
  const ranked = served ? (await pool.query('SELECT count(*)::int AS n FROM user_rank_scores WHERE user_id = $1 AND version = $2', [userId, -row.id])).rows[0].n : null;
  const busy = row.state === 'queued' || row.state === 'building';
  return {
    code: country, state: served ? 'ready' : row.state === 'failed' ? 'unavailable' : 'running', version: served ? -row.id : 0, ranked,
    progress: !served && busy ? { scanned: row.scanned, total_estimate: row.total_estimate } : null,
  };
}
