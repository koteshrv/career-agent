import { getMeiliClient, getMeiliSyncStatus, getSyncCursor, isMeiliEnabled, diffMeiliSettings, desiredMeiliSettings } from '../meili';
import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { retentionReport } from '../retention';
import { requireAdmin } from './admin';
import { SaasError } from './session';

// Counting visible jobs scans ~1.2M rows (3-10 s on a big database) and the Search tab polls it, so keep it 5 min.
let visibleCache: { at: number; v: Promise<{ rows: { n: number }[] } | null> } | null = null;
function visibleJobCount() {
  if (!visibleCache || Date.now() - visibleCache.at > 300_000) {
    const v = pool.query(`SELECT count(*)::int AS n FROM jobs WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL`).catch(() => null);
    visibleCache = { at: Date.now(), v };
    void v.then((r) => { if (!r) visibleCache = null; }); // a failed count is retried on the next poll
  }
  return visibleCache.v;
}

/**
 * Admin observability reads (migration 0085, src/errorLog.ts, src/cronRuns.ts, src/retention.ts):
 *   GET /v1/admin/errors, GET /v1/admin/errors/:id, GET /v1/admin/cron-runs, GET /v1/admin/retention,
 *   GET /v1/admin/extension. All admin-only, no-store.
 */
const COLS = `e.id::float8 AS id, e.at, e.req_id, e.method, e.route, e.status, e.user_id, e.source, e.message, e.body_excerpt, e.stack, e.ua, u.email AS user_email`;
const escapeLike = (s: string) => s.replace(/[%_\\]/g, '\\$&');
const limitOf = (v: unknown, max = 200) => Math.min(Math.max(parseInt(String(v ?? ''), 10) || 50, 1), max);

export async function adminObsRoutes(app: FastifyInstance) {
  app.get('/v1/admin/errors', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as Record<string, string | undefined>;
    const params: unknown[] = [];
    const where: string[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    if (q.since) {
      if (Number.isNaN(Date.parse(q.since))) throw new SaasError(400, 'invalid_input', '`since` must be an ISO time.');
      where.push(`e.at >= ${p(new Date(q.since))}`);
    }
    if (q.status) {
      const s = Number(q.status);
      if (!Number.isInteger(s)) throw new SaasError(400, 'invalid_input', '`status` must be an HTTP status.');
      where.push(`e.status = ${p(s)}`);
    }
    if (q.route) where.push(`e.route ILIKE ${p(`%${escapeLike(q.route)}%`)}`);
    if (q.source) where.push(`e.source = ${p(q.source)}`);
    if (q.req_id) where.push(`e.req_id = ${p(q.req_id)}`);
    if (q.q) { const like = p(`%${escapeLike(q.q)}%`); where.push(`(e.message ILIKE ${like} OR e.route ILIKE ${like} OR e.req_id = ${p(q.q)})`); }
    if (q.before) {
      const b = Number(q.before);
      if (!Number.isInteger(b)) throw new SaasError(400, 'invalid_input', '`before` is the `next_before` of the previous page.');
      where.push(`e.id < ${p(b)}`);
    }
    const limit = limitOf(q.limit);
    const { rows } = await pool.query(
      `SELECT ${COLS} FROM error_log e LEFT JOIN users u ON u.id = e.user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.id DESC LIMIT ${p(limit + 1)}`, params
    );
    const items = rows.slice(0, limit);
    reply.header('Cache-Control', 'no-store');
    return { items, next_before: rows.length > limit ? items[items.length - 1].id : null };
  });

  app.get('/v1/admin/errors/:id', async (request, reply) => {
    await requireAdmin(request);
    const id = (request.params as { id: string }).id;
    if (!/^\d{1,15}$/.test(id)) throw new SaasError(404, 'not_found', 'No such error.');
    const { rows } = await pool.query(`SELECT ${COLS} FROM error_log e LEFT JOIN users u ON u.id = e.user_id WHERE e.id = $1`, [id]);
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such error.');
    reply.header('Cache-Control', 'no-store');
    return rows[0];
  });

  app.get('/v1/admin/cron-runs', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as Record<string, string | undefined>;
    const [runs, summary] = await Promise.all([
      pool.query(
        `SELECT id::float8 AS id, job, started_at, finished_at, status, duration_ms, error, stats FROM cron_runs
         WHERE ($1::text IS NULL OR job = $1) AND ($2::text IS NULL OR status = $2) ORDER BY started_at DESC, id DESC LIMIT $3`,
        [q.job || null, q.status || null, limitOf(q.limit)]
      ),
      pool.query(
        `SELECT job, max(started_at) AS last_run_at, (array_agg(status ORDER BY started_at DESC, id DESC))[1] AS last_status,
                count(*) FILTER (WHERE status = 'ok' AND started_at > now() - interval '24 hours')::int AS ok_24h,
                count(*) FILTER (WHERE status IN ('error', 'timeout') AND started_at > now() - interval '24 hours')::int AS fail_24h,
                (avg(duration_ms) FILTER (WHERE started_at > now() - interval '24 hours'))::int AS avg_ms_24h
         FROM cron_runs WHERE started_at > now() - interval '30 days' GROUP BY job ORDER BY job`
      ),
    ]);
    reply.header('Cache-Control', 'no-store');
    return { items: runs.rows, summary: summary.rows };
  });

  app.get('/v1/admin/meili', async (request, reply) => {
    await requireAdmin(request);
    reply.header('Cache-Control', 'no-store');
    const status = getMeiliSyncStatus();
    if (!isMeiliEnabled()) return { ...status, postgres_docs: null, pending_changes: null, drift: null, settings_drift: null, enqueued_tasks: null, runs: [] };
    const client = getMeiliClient();
    // The in-memory status is per process and empty right after a restart, so read the live numbers here.
    const cursor = await getSyncCursor(client).catch(() => null);
    const [pg, pending, stats, enqueued, runs, liveSettings] = await Promise.all([
      visibleJobCount(),
      cursor
        ? pool.query(`SELECT count(*)::int AS n FROM jobs WHERE updated_at > $1`, [cursor]).catch(() => null)
        : Promise.resolve(null),
      client.getStats(client.index).catch(() => null),
      client.getEnqueuedTaskCount().catch(() => null),
      pool
        .query(
          `SELECT job, status, started_at, finished_at, error, stats FROM (
             SELECT *, row_number() OVER (PARTITION BY job ORDER BY started_at DESC) rn
             FROM cron_runs WHERE job IN ('meili-sync', 'meili-reconcile')
           ) t WHERE rn <= 5 ORDER BY started_at DESC`
        )
        .catch(() => ({ rows: [] })),
      client.getSettings(client.index).catch(() => null),
    ]);
    const postgresDocs = pg?.rows[0]?.n ?? null;
    const docCount = stats?.numberOfDocuments ?? status.doc_count;
    return {
      ...status,
      cursor: cursor ? cursor.toISOString() : status.cursor,
      lag_seconds: cursor ? Math.max(0, Math.round((Date.now() - cursor.getTime()) / 1000)) : status.lag_seconds,
      doc_count: docCount,
      is_indexing: stats?.isIndexing ?? status.is_indexing,
      postgres_docs: postgresDocs,
      pending_changes: pending?.rows[0]?.n ?? null,
      drift: postgresDocs != null && docCount != null ? postgresDocs - docCount : null,
      // Live index settings against sync.ts's constants: [] is in step, null is unreadable. Fix a drift by redeploying (applyMeiliSettings at boot).
      settings_drift: liveSettings ? diffMeiliSettings(liveSettings, desiredMeiliSettings()) : null,
      enqueued_tasks: enqueued,
      runs: runs.rows,
    };
  });

  app.get('/v1/admin/retention', async (request, reply) => {
    await requireAdmin(request);
    reply.header('Cache-Control', 'no-store');
    return retentionReport();
  });

  // Extension usage from the web app's extension_* events (extension_seen {version} once a session, extension_apply, extension_autofill).
  app.get('/v1/admin/extension', async (request, reply) => {
    await requireAdmin(request);
    const days = Math.min(Math.max(Number((request.query as { days?: string }).days) || 30, 1), 365);
    const [totals, versions, daily, users] = await Promise.all([
      pool.query(
        `SELECT count(DISTINCT user_id)::int AS installed_users,
                count(DISTINCT user_id) FILTER (WHERE at > now() - interval '7 days')::int AS active_7d,
                count(DISTINCT user_id) FILTER (WHERE at > now() - interval '1 day')::int AS active_1d
         FROM product_events WHERE name IN ('extension_seen', 'extension_apply', 'extension_autofill') AND user_id IS NOT NULL`
      ),
      pool.query(
        `SELECT version, count(*)::int AS users FROM (
           SELECT DISTINCT ON (user_id) COALESCE(NULLIF(props->>'version', ''), 'unknown') AS version
           FROM product_events WHERE name = 'extension_seen' AND user_id IS NOT NULL AND at > now() - make_interval(days => $1)
           ORDER BY user_id, at DESC
         ) v GROUP BY version ORDER BY users DESC, version DESC`, [days]
      ),
      pool.query(
        `SELECT to_char(d::date, 'YYYY-MM-DD') AS day,
                (SELECT count(DISTINCT user_id)::int FROM product_events
                 WHERE name IN ('extension_seen', 'extension_apply', 'extension_autofill') AND user_id IS NOT NULL
                   AND at >= d AND at < d + interval '1 day') AS users
         FROM generate_series(date_trunc('day', now()) - make_interval(days => $1 - 1), date_trunc('day', now()), interval '1 day') d ORDER BY d`, [days]
      ),
      pool.query(
        `SELECT u.id::text, u.email, max(e.at) AS last_seen,
                (array_agg(e.props->>'version' ORDER BY e.at DESC) FILTER (WHERE e.name = 'extension_seen'))[1] AS version,
                count(*) FILTER (WHERE e.name = 'extension_apply')::int AS applies,
                count(*) FILTER (WHERE e.name = 'extension_autofill')::int AS autofills
         FROM product_events e JOIN users u ON u.id = e.user_id
         WHERE e.name IN ('extension_seen', 'extension_apply', 'extension_autofill') GROUP BY u.id, u.email ORDER BY max(e.at) DESC LIMIT 200`
      ),
    ]);
    reply.header('Cache-Control', 'no-store');
    return { ...totals.rows[0], versions: versions.rows, daily: daily.rows, users: users.rows };
  });
}
