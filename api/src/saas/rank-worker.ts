import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Client } from 'pg';
import { extraFilterSql, hardFilters, CandidateRankItem, CandidateFilters, compareCandidates, exactPruneCondition, keywordQuery, rankAllBar } from './matching.js';
import { matchScore, skillParts, skillSpellings, SIM_NEUTRAL } from './matchscore.js';
import { diversify } from './diversify.js';
import { escapeLike } from '../app.js';
import type { Profile } from './profile.js';

export interface RankWorkerData {
  userId: string;
  profile: Profile;
  filters: CandidateFilters;
  databaseUrl: string;
  minScore: number;
  exactSnapDepth: number;
  profileVec: string | null;
  rankingMode?: 'exact' | 'skill_overlap';
  /** Points under minScore an estimate-only job may sit and still be listed (see RANK_ALL_MARGIN). Default 0. */
  gateMargin?: number;
}

export type RankWorkerMessage =
  | { type: 'progress'; scanned: number; total_estimate: number | null }
  | { type: 'done'; rankedIds: string[]; scanned: number; total_estimate: number | null }
  | { type: 'error'; error: string };

/** Rank all never caps one employer's places: a company with 20 matching jobs gets all 20. Only exact copies are dropped. */
export const RANK_ALL_PER_COMPANY = Infinity;

/**
 * Keeps the best `keep` candidates in `m`, best first by compareCandidates, with the same rule as the final diversify
 * (exact copies dropped, no per-company cap). Greedy over a sorted list, so later chunks can only push kept rows down,
 * never resurrect a trimmed one.
 */
export function trimCandidates(m: Map<string, CandidateRankItem>, keep: number): void {
  const kept = diversify(Array.from(m.values()).sort(compareCandidates), keep, RANK_ALL_PER_COMPANY);
  m.clear();
  for (const c of kept) m.set(c.gk, c);
}

/**
 * One row's score, or null when it is below minScore (an estimate-only row gets `margin` points of slack). Pro (hasVec): a job without an embedding gets the neutral
 * similarity, not +0, so fresh un-embedded jobs are not buried. minScore gates the skill/role score, never the vector
 * bonus (else Pro lets marginal jobs through). Free (no vec): sim is null and this is the old rule exactly.
 */
export function scoreRow(profile: Profile, job: Parameters<typeof matchScore>[1], rawSim: number | null, score: number | null, hasVec: boolean, minScore: number, margin = 0) {
  const sim = rawSim ?? (hasVec ? SIM_NEUTRAL : null);
  const res = matchScore(profile, job, sim);
  const shownScore = score ?? res.match;
  const gateScore = score ?? (sim == null ? res.match : matchScore(profile, job, null).match);
  if (!((shownScore > 0 || (sim != null && sim > 0)) && gateScore >= (score != null ? minScore : rankAllBar(minScore, margin)))) return null;
  return { sim, res, score, shownScore };
}

export async function executeRankBuild(
  data: RankWorkerData,
  onProgress?: (scanned: number, total_estimate: number | null) => void
): Promise<{ rankedIds: string[]; scanned: number; total_estimate: number | null }> {
  const { userId, profile, filters, databaseUrl, minScore, exactSnapDepth, profileVec, rankingMode, gateMargin = 0 } = data;
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  const bestByGroup = new Map<string, CandidateRankItem>();
  let scanned = 0;
  let totalEstimate: number | null = null;

  try {
    const params: unknown[] = [userId];
    const next = (v: unknown) => `$${params.push(v)}`;
    let where = hardFilters(profile, next);

    if (filters.company) where += ` AND j.company ILIKE ${next(`%${escapeLike(filters.company)}%`)}`;
    if (filters.country) where += ` AND j.country_code = ${next(filters.country)}`;
    where += extraFilterSql(filters, next);
    if (filters.workplace_type) where += ` AND j.workplace_type = ${next(filters.workplace_type)}`;
    if (!filters.include_hidden) where += ` AND j.hidden_reason IS NULL`;
    if (filters.posted_within_days) {
      where += ` AND COALESCE(j.posted_at, j.created_at) >= now() - (INTERVAL '1 day' * ${next(filters.posted_within_days)}::int)`;
    }
    if (filters.q?.trim()) {
      const q = filters.q.trim();
      const { rows } = await client.query("SELECT numnode(websearch_to_tsquery('english', $1)) AS n", [q]);
      if (rows[0]?.n > 0) where += ` AND j.search_tsv @@ websearch_to_tsquery('english', ${next(q)})`;
      else where += ` AND (j.title ILIKE ${next(`%${escapeLike(q)}%`)} OR j.company ILIKE $${params.length})`;
    }

    if (rankingMode === 'skill_overlap') {
      const parts = skillParts(profile.skills ?? []).slice(0, 30);
      const spellings = skillSpellings(parts);
      const titleQuery = keywordQuery([...(profile.target_roles ?? []), ...parts]);
      const candidateFetchLimit = Math.max(exactSnapDepth, 3000);

      const pools: string[] = [];
      if (spellings.length > 0) {
        const sk = next(spellings);
        pools.push(`(SELECT j.id FROM jobs j WHERE ${where} AND j.skills && ${sk}::text[] ORDER BY j.created_at DESC LIMIT ${candidateFetchLimit})`);
      }
      if (titleQuery) {
        const tq = next(titleQuery);
        pools.push(`(SELECT j.id FROM jobs j WHERE ${where} AND to_tsvector('english', coalesce(j.title, '')) @@ websearch_to_tsquery('english', ${tq}) ORDER BY j.created_at DESC LIMIT ${candidateFetchLimit})`);
      }
      if (pools.length === 0) {
        pools.push(`(SELECT j.id FROM jobs j WHERE ${where} ORDER BY j.created_at DESC LIMIT ${candidateFetchLimit})`);
      }

      const querySql = `
        WITH top AS (${pools.join(' UNION ')})
        SELECT j.id, j.company, j.title, COALESCE(j.group_id, j.id::text) AS gk,
               j.skills, j.yoe_min, j.yoe_max, j.seniority, s.score, s.verdict,
               COALESCE(j.posted_at, j.created_at) AS posted_at
        FROM jobs j
        JOIN top ON top.id = j.id
        LEFT JOIN user_job_scores s ON s.user_id = $1 AND s.job_id = j.id
      `;

      const { rows } = await client.query(querySql, params);
      scanned = rows.length;
      totalEstimate = rows.length;
      onProgress?.(scanned, totalEstimate);

      for (const r of rows) {
        const res = matchScore(
          profile,
          { title: r.title, skills: r.skills ?? [], yoe_min: r.yoe_min, yoe_max: r.yoe_max, seniority: r.seniority },
          null
        );
        const score = r.score != null ? Number(r.score) : null;
        const shownScore = score ?? res.match;

        if (!((shownScore > 0) && shownScore >= (score != null ? minScore : rankAllBar(minScore, gateMargin)))) {
          continue;
        }

        const cand: CandidateRankItem = {
          id: r.id as string,
          gk: r.gk as string,
          company: r.company as string,
          similarity: null,
          match: res.match,
          score,
          shownScore,
          posted_at: r.posted_at ? new Date(r.posted_at).getTime() : 0,
        };

        const existing = bestByGroup.get(cand.gk);
        if (!existing || compareCandidates(cand, existing) < 0) {
          bestByGroup.set(cand.gk, cand);
        }
      }
    } else {
      // Provable SQL prune condition
      const prune = exactPruneCondition(profile, next);
      if (prune.pruned) {
        where += ` AND ${prune.whereClause}`;
      }

      const querySql = `
        SELECT j.id, j.company, j.title, COALESCE(j.group_id, j.id::text) AS gk,
               j.skills, j.yoe_min, j.yoe_max, j.seniority, s.score, s.verdict,
               ${profileVec ? `1 - (e.embedding <=> $${params.length + 1}::vector)` : 'NULL::float'} AS similarity,
               COALESCE(j.posted_at, j.created_at) AS posted_at
        FROM jobs j
        LEFT JOIN user_job_scores s ON s.user_id = $1 AND s.job_id = j.id
        ${profileVec ? 'LEFT JOIN job_embeddings e ON e.job_id = j.id' : ''}
        WHERE ${where}
      `;
      const queryParams = profileVec ? [...params, profileVec] : params;

      // Fast estimate of total rows using EXPLAIN (takes ~1-5ms)
      try {
        const explainRes = await client.query(`EXPLAIN (FORMAT JSON) ${querySql}`, queryParams);
        const planRows = explainRes.rows?.[0]?.['QUERY PLAN']?.[0]?.Plan?.['Plan Rows'];
        if (typeof planRows === 'number' && Number.isFinite(planRows)) {
          totalEstimate = planRows;
        }
      } catch {
        // Non-fatal if EXPLAIN fails
      }

      onProgress?.(0, totalEstimate);

      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '300s'");
      await client.query(`DECLARE exact_cur NO SCROLL CURSOR FOR ${querySql}`, queryParams);

      while (true) {
        const { rows } = await client.query('FETCH 5000 FROM exact_cur');
        if (rows.length === 0) break;
        scanned += rows.length;

        for (const r of rows) {
          const sc = scoreRow(profile, { title: r.title, skills: r.skills ?? [], yoe_min: r.yoe_min, yoe_max: r.yoe_max, seniority: r.seniority },
            r.similarity != null ? Number(r.similarity) : null, r.score != null ? Number(r.score) : null, !!profileVec, minScore, gateMargin);
          if (!sc) continue;
          const { sim, res, score, shownScore } = sc;

          const cand: CandidateRankItem = {
            id: r.id as string,
            gk: r.gk as string,
            company: r.company as string,
            similarity: sim,
            match: res.match,
            score,
            shownScore,
            posted_at: r.posted_at ? new Date(r.posted_at).getTime() : 0,
          };

          const existing = bestByGroup.get(cand.gk);
          if (!existing || compareCandidates(cand, existing) < 0) {
            bestByGroup.set(cand.gk, cand);
          }
        }

        if (bestByGroup.size > 10000) trimCandidates(bestByGroup, exactSnapDepth + 1000);

        onProgress?.(scanned, totalEstimate);

        // Low CPU impact: yield between 5000-row batches
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      await client.query('COMMIT');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end().catch(() => {});
  }

  const allCandidates = Array.from(bestByGroup.values());
  allCandidates.sort(compareCandidates);
  const diversified = diversify(allCandidates, exactSnapDepth, RANK_ALL_PER_COMPANY);
  const rankedIds = diversified.map((c) => c.id);

  return { rankedIds, scanned, total_estimate: totalEstimate };
}

if (!isMainThread && parentPort) {
  const data = workerData as RankWorkerData;
  executeRankBuild(data, (scanned, total_estimate) => {
    parentPort?.postMessage({ type: 'progress', scanned, total_estimate } satisfies RankWorkerMessage);
  })
    .then(({ rankedIds, scanned, total_estimate }) => {
      parentPort?.postMessage({ type: 'done', rankedIds, scanned, total_estimate } satisfies RankWorkerMessage);
    })
    .catch((err) => {
      parentPort?.postMessage({ type: 'error', error: err?.message || String(err) } satisfies RankWorkerMessage);
    });
}
