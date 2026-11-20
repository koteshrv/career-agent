import type { FastifyInstance } from 'fastify';
import { pool } from './db';
import { warmCached } from './warm';

/**
 * GET /v1/jobs/:id/stats: public aggregate counts for one posting, never who. Views (job_view) and apply clicks (apply_click)
 * from product_events over the last 30 days; the web records the job id in props since 2026-11-16, so older events do not count.
 * A count under MIN_COUNT is returned as null (a handful of events says nothing and could identify someone).
 */
export const STATS_WINDOW_DAYS = 30;
export const MIN_COUNT = 5;
const STATS_CACHE_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const hideSmall = (n: number): number | null => (n >= MIN_COUNT ? n : null);

type Query = (sql: string, params: unknown[]) => Promise<{ rows: { views: number; applies: number }[] }>;

export async function jobStats(jobId: string, query: Query = (sql, params) => pool.query(sql, params)) {
  const { rows } = await query(
    `SELECT count(*) FILTER (WHERE name = 'job_view')::int AS views, count(*) FILTER (WHERE name = 'apply_click')::int AS applies
     FROM product_events
     WHERE name IN ('job_view', 'apply_click') AND at > now() - make_interval(days => $2) AND props->>'job_id' = $1`,
    [jobId, STATS_WINDOW_DAYS]
  );
  return { job_id: jobId, window_days: STATS_WINDOW_DAYS, min_count: MIN_COUNT, views: hideSmall(rows[0]?.views ?? 0), applies: hideSmall(rows[0]?.applies ?? 0) };
}

export async function jobStatsRoutes(app: FastifyInstance) {
  app.get('/v1/jobs/:id/stats', async (request, reply) => {
    const id = String((request.params as { id?: string }).id ?? '').toLowerCase();
    if (!UUID.test(id)) return reply.status(400).send({ error: 'Invalid job id format (expected UUID)' });
    const body = await warmCached(`jobstats:${id}`, STATS_CACHE_MS, () => jobStats(id));
    reply.header('Cache-Control', 'public, max-age=300');
    return body;
  });
}
