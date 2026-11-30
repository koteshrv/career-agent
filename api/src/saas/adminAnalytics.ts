import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { featureLabel, SCOPE_SQL } from './aiPricing';
import { requireAdmin } from './admin';
import { SaasError } from './session';

export interface ProductMetrics {
  dau: number;
  wau: number;
  mau: number;
  dau_series_30d: { day: string; users: number }[];
  new_users_series_30d: { day: string; users: number }[];
  top_users_7d: {
    user_id: string;
    email: string | null;
    ai_requests: number;
    searches: number;
    applies: number;
    events: number;
  }[];
  retention: { cohort_day: string; size: number; d1: number; d7: number; d30: number }[];
  funnel_7d: {
    signups: number;
    profile_done: number;
    first_search: number;
    first_apply: number;
    first_ai: number;
  };
  ai: {
    requests: number;
    failed: number;
    failure_rate: number;
    out_of_credits: number;
  };
}

let metricsCache: { data: ProductMetrics | null; at: number; busy: boolean } = {
  data: null,
  at: 0,
  busy: false,
};

export function _resetMetricsCache(): void {
  metricsCache = { data: null, at: 0, busy: false };
}

async function hasProductEvents(): Promise<boolean> {
  const { rows } = await pool.query(`SELECT to_regclass('public.product_events') AS tbl`);
  return Boolean(rows[0]?.tbl);
}

async function computeProductMetrics(hasEvents: boolean): Promise<ProductMetrics> {
  const eventsSubquery = hasEvents
    ? `SELECT user_id, at, name FROM product_events WHERE user_id IS NOT NULL AND COALESCE(props->>'feature', '') <> 'background_match'`  // the cron's own ranking is not the user being active
    : `SELECT NULL::uuid AS user_id, NULL::timestamptz AS at, ''::text AS name WHERE false`;

  const [activeUsersRow, dauSeries, newUsersSeries, topUsers, retention, funnel, aiMetrics] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(DISTINCT user_id) FILTER (WHERE last_seen > now() - interval '24 hours')::int AS dau,
        COUNT(DISTINCT user_id) FILTER (WHERE last_seen > now() - interval '7 days')::int AS wau,
        COUNT(DISTINCT user_id) FILTER (WHERE last_seen > now() - interval '30 days')::int AS mau
      FROM (
        SELECT user_id, last_seen_at AS last_seen FROM sessions WHERE last_seen_at > now() - interval '30 days'
        UNION ALL
        SELECT user_id, at AS last_seen FROM (${eventsSubquery}) pe WHERE at > now() - interval '30 days'
      ) combined
    `),

    pool.query(`
      WITH days AS (
        SELECT generate_series(current_date - 29, current_date, '1 day')::date AS day
      ),
      daily_users AS (
        SELECT DISTINCT user_id, last_seen_at::date AS day
        FROM sessions
        WHERE last_seen_at >= current_date - 29
        UNION
        SELECT DISTINCT user_id, at::date AS day
        FROM (${eventsSubquery}) pe
        WHERE at >= current_date - 29
      )
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COUNT(u.user_id)::int AS users
      FROM days d
      LEFT JOIN daily_users u ON u.day = d.day
      GROUP BY d.day
      ORDER BY d.day
    `),

    pool.query(`
      SELECT to_char(d, 'YYYY-MM-DD') AS day,
             (SELECT COUNT(*)::int FROM users u WHERE u.deleted_at IS NULL AND u.created_at::date = d) AS users
      FROM generate_series(current_date - 29, current_date, '1 day') d
      ORDER BY d
    `),

    pool.query(`
      WITH recent_ai AS (
        SELECT user_id, count(*)::int AS cnt
        FROM ai_requests
        WHERE user_id IS NOT NULL AND feature <> 'background_match' AND created_at > now() - interval '7 days'
        GROUP BY user_id
      ),
      recent_searches AS (
        SELECT user_id, count(*)::int AS cnt
        FROM (${eventsSubquery}) pe
        WHERE name = 'search' AND at > now() - interval '7 days'
        GROUP BY user_id
      ),
      recent_applies AS (
        SELECT user_id, count(*)::int AS cnt
        FROM (
          SELECT user_id FROM (${eventsSubquery}) pe WHERE name = 'apply_click' AND at > now() - interval '7 days'
          UNION ALL
          SELECT user_id FROM user_pipeline WHERE updated_at > now() - interval '7 days' AND status = 'APPLIED'
        ) a
        GROUP BY user_id
      ),
      recent_events AS (
        SELECT user_id, count(*)::int AS cnt
        FROM (${eventsSubquery}) pe
        WHERE at > now() - interval '7 days'
        GROUP BY user_id
      ),
      active_u AS (
        SELECT DISTINCT user_id FROM (
          SELECT user_id FROM recent_ai
          UNION
          SELECT user_id FROM recent_searches
          UNION
          SELECT user_id FROM recent_applies
          UNION
          SELECT user_id FROM recent_events
        ) x WHERE user_id IS NOT NULL
      )
      SELECT
        u.id AS user_id,
        u.email,
        COALESCE(ai.cnt, 0)::int AS ai_requests,
        COALESCE(s.cnt, 0)::int AS searches,
        COALESCE(ap.cnt, 0)::int AS applies,
        COALESCE(ev.cnt, 0)::int AS events
      FROM active_u act
      JOIN users u ON u.id = act.user_id AND u.deleted_at IS NULL
      LEFT JOIN recent_ai ai ON ai.user_id = u.id
      LEFT JOIN recent_searches s ON s.user_id = u.id
      LEFT JOIN recent_applies ap ON ap.user_id = u.id
      LEFT JOIN recent_events ev ON ev.user_id = u.id
      ORDER BY (COALESCE(ai.cnt, 0) + COALESCE(s.cnt, 0) + COALESCE(ap.cnt, 0) + COALESCE(ev.cnt, 0)) DESC
      LIMIT 20
    `),

    pool.query(`
      WITH cohorts AS (
        SELECT id AS user_id, created_at::date AS cohort_day
        FROM users
        WHERE deleted_at IS NULL AND created_at >= current_date - 30
      ),
      activity AS (
        SELECT user_id, last_seen_at::date AS act_day
        FROM sessions
        WHERE last_seen_at >= current_date - 30
        UNION
        SELECT user_id, at::date AS act_day
        FROM (${eventsSubquery}) pe
        WHERE at >= current_date - 30
      )
      SELECT
        to_char(c.cohort_day, 'YYYY-MM-DD') AS cohort_day,
        COUNT(DISTINCT c.user_id)::int AS size,
        COUNT(DISTINCT c.user_id) FILTER (WHERE a.act_day = c.cohort_day + 1)::int AS d1,
        COUNT(DISTINCT c.user_id) FILTER (WHERE a.act_day = c.cohort_day + 7)::int AS d7,
        COUNT(DISTINCT c.user_id) FILTER (WHERE a.act_day = c.cohort_day + 30)::int AS d30
      FROM cohorts c
      LEFT JOIN activity a ON a.user_id = c.user_id
      GROUP BY c.cohort_day
      ORDER BY c.cohort_day DESC
    `),

    pool.query(`
      WITH recent_signups AS (
        SELECT id FROM users WHERE deleted_at IS NULL AND created_at > now() - interval '7 days'
      )
      SELECT
        COUNT(*)::int AS signups,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM user_profiles up WHERE up.user_id = s.id
          UNION
          SELECT 1 FROM resumes r WHERE r.user_id = s.id
          UNION
          SELECT 1 FROM (${eventsSubquery}) pe WHERE pe.user_id = s.id AND pe.name = 'resume_build'
        ))::int AS profile_done,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM (${eventsSubquery}) pe WHERE pe.user_id = s.id AND pe.name = 'search'
          UNION
          SELECT 1 FROM saved_searches ss WHERE ss.user_id = s.id
        ))::int AS first_search,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM (${eventsSubquery}) pe WHERE pe.user_id = s.id AND pe.name = 'apply_click'
          UNION
          SELECT 1 FROM user_pipeline up WHERE up.user_id = s.id AND up.status = 'APPLIED'
        ))::int AS first_apply,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM ai_requests ar WHERE ar.user_id = s.id
          UNION
          SELECT 1 FROM (${eventsSubquery}) pe WHERE pe.user_id = s.id AND pe.name IN ('ai_call', 'ai_fail')
        ))::int AS first_ai
      FROM recent_signups s
    `),

    pool.query(`
      SELECT
        COUNT(*)::int AS requests,
        COUNT(*) FILTER (WHERE status <> 'ok')::int AS failed,
        COALESCE(COUNT(*) FILTER (WHERE status <> 'ok')::float / NULLIF(COUNT(*), 0), 0)::float AS failure_rate,
        (SELECT COUNT(*)::int FROM (${eventsSubquery}) pe WHERE name = 'out_of_credits' AND at > now() - interval '7 days') AS out_of_credits
      FROM ai_requests
      WHERE created_at > now() - interval '7 days'
    `),
  ]);

  const dauWauMau = activeUsersRow.rows[0] ?? { dau: 0, wau: 0, mau: 0 };
  const funnelRow = funnel.rows[0] ?? { signups: 0, profile_done: 0, first_search: 0, first_apply: 0, first_ai: 0 };
  const aiRow = aiMetrics.rows[0] ?? { requests: 0, failed: 0, failure_rate: 0, out_of_credits: 0 };

  return {
    dau: dauWauMau.dau,
    wau: dauWauMau.wau,
    mau: dauWauMau.mau,
    dau_series_30d: dauSeries.rows,
    new_users_series_30d: newUsersSeries.rows,
    top_users_7d: topUsers.rows,
    retention: retention.rows,
    funnel_7d: {
      signups: funnelRow.signups,
      profile_done: funnelRow.profile_done,
      first_search: funnelRow.first_search,
      first_apply: funnelRow.first_apply,
      first_ai: funnelRow.first_ai,
    },
    ai: {
      requests: aiRow.requests,
      failed: aiRow.failed,
      failure_rate: Math.round(aiRow.failure_rate * 1000) / 1000,
      out_of_credits: aiRow.out_of_credits,
    },
  };
}

export async function adminAnalyticsRoutes(app: FastifyInstance) {
  // Live now strip: a user is active when ANY signal lands in the window, from the product events (src/events.ts) or from
  // server-side facts that do not depend on the browser reporting (AI calls, pipeline saves/moves, session heartbeat, sign-ins).
  app.get('/v1/admin/live', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as Record<string, string | undefined>;
    const w = q.window !== undefined && q.window !== '' ? Number(q.window.replace(/m$/, '')) : 5;
    if (![5, 30, 60].includes(w)) {
      throw new SaasError(400, 'invalid_input', '`window` must be 5, 30, or 60.');
    }

    const hasEvents = await hasProductEvents();
    const events = hasEvents
      ? `SELECT user_id, at, name AS what, 'events' AS src FROM product_events WHERE user_id IS NOT NULL AND COALESCE(props->>'feature', '') <> 'background_match' AND at > now() - make_interval(mins => $1)`
      : `SELECT NULL::uuid AS user_id, NULL::timestamptz AS at, NULL::text AS what, NULL::text AS src WHERE false`;
    const signals = `
      ${events}
      UNION ALL SELECT user_id, created_at, 'ai: ' || feature, 'server' FROM ai_requests WHERE user_id IS NOT NULL AND feature <> 'background_match' AND created_at > now() - make_interval(mins => $1)
      UNION ALL SELECT user_id, updated_at, 'pipeline: ' || lower(status), 'server' FROM user_pipeline WHERE updated_at > now() - make_interval(mins => $1)
      UNION ALL SELECT user_id, last_seen_at, 'session', 'server' FROM sessions WHERE last_seen_at > now() - make_interval(mins => $1) AND expires_at > now()
      UNION ALL SELECT user_id, created_at, 'sign-in', 'server' FROM sessions WHERE created_at > now() - make_interval(mins => $1)`;

    const [usersResult, totals] = await Promise.all([
      pool.query(
        `WITH sig AS (${signals}),
         latest AS (SELECT DISTINCT ON (user_id) user_id, at, what FROM sig ORDER BY user_id, at DESC)
         SELECT u.id, u.email, to_char(l.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_at, l.what AS last_what
         FROM latest l JOIN users u ON u.id = l.user_id AND u.deleted_at IS NULL
         ORDER BY l.at DESC LIMIT 100`,
        [w]
      ),
      pool.query(
        `WITH sig AS (${signals})
         SELECT (SELECT count(DISTINCT s.user_id)::int FROM sig s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL) AS active_users,
                (SELECT count(DISTINCT s.user_id)::int FROM sig s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL WHERE s.src = 'events') AS events,
                (SELECT count(DISTINCT s.user_id)::int FROM sig s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL WHERE s.src = 'server') AS server,
                (SELECT count(*)::int FROM sessions WHERE last_seen_at > now() - make_interval(mins => $1) AND expires_at > now()) AS sessions`,
        [w]
      ),
    ]);

    const t = totals.rows[0] ?? {};
    reply.header('Cache-Control', 'no-store');
    return {
      window: w,
      window_min: w,
      active_users: t.active_users ?? 0,
      sessions: t.sessions ?? 0,
      signed_in_sessions: t.sessions ?? 0, // old name, kept for the current dashboard
      by_source: { events: t.events ?? 0, server: t.server ?? 0 },
      users: usersResult.rows,
    };
  });

  // Cross-user activity feed
  app.get('/v1/admin/activity-feed', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as { before?: string; types?: string; limit?: string; user?: string; status?: string; system?: string; since?: string; until?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 100);
    for (const k of ['since', 'until'] as const) {
      if (q[k] && Number.isNaN(Date.parse(q[k]!))) throw new SaasError(400, 'invalid_input', `\`${k}\` must be an ISO time.`);
    }
    const showSystem = q.system === '1' || q.system === 'true';

    let ts: string | null = null;
    let key: string | null = null;
    if (q.before) {
      const bar = q.before.indexOf('|');
      ts = bar < 0 ? q.before : q.before.slice(0, bar);
      key = bar < 0 ? '\uffff' : q.before.slice(bar + 1).slice(0, 200);
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/.test(ts)) {
        throw new SaasError(400, 'invalid_input', '`before` is the `next` value of the previous page.');
      }
    }

    const typeFilter = q.types ? q.types.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean) : [];
    const hasEvents = await hasProductEvents();
    const branches: string[] = [];
    const params: unknown[] = [ts, key, limit + 1];
    const p = (v: unknown) => `$${params.push(v)}`;
    // Shared filters, applied inside each branch so the per-branch LIMIT still sees the right rows.
    const userP = q.user ? p(`%${q.user.trim().replace(/[%_\\]/g, '\\$&')}%`) : null;
    const statusWord = (q.status ?? '').trim().toLowerCase();
    const statusP = statusWord && statusWord !== 'ok' && statusWord !== 'failed' ? p(statusWord) : null;
    const sinceP = q.since ? p(new Date(q.since)) : null;
    const untilP = q.until ? p(new Date(q.until)) : null;
    // status: ok | failed | any literal (429, 500, an application status). ok/failed read the AI status and the event HTTP status.
    const EVENT_FAIL = `(e.status >= 400 OR e.name IN ('ai_fail', 'api_error', 'client_error'))`;
    const statusSql = (kind: 'event' | 'ai' | 'other', status: string) => {
      if (statusWord === 'ok') return kind === 'ai' ? `AND ${status} = 'ok'` : kind === 'event' ? `AND NOT ${EVENT_FAIL}` : 'AND FALSE';
      if (statusWord === 'failed') return kind === 'ai' ? `AND ${status} <> 'ok'` : kind === 'event' ? `AND ${EVENT_FAIL}` : 'AND FALSE';
      return statusP ? `AND lower(${status}) = ${statusP}` : '';
    };
    const common = (at: string, uid: string, status: string, kind: 'event' | 'ai' | 'other') => [
      userP && `AND (u.email ILIKE ${userP} OR ${uid}::text ILIKE ${userP})`,
      statusSql(kind, status),
      sinceP && `AND ${at} >= ${sinceP}`,
      untilP && `AND ${at} <= ${untilP}`,
    ].filter(Boolean).join(' ');

    const includeEvents = typeFilter.length === 0 || typeFilter.includes('event') || typeFilter.some((t) =>
      ['signup', 'login', 'search', 'job_view', 'apply_click', 'job_save', 'resume_build', 'ai_call', 'ai_fail',
       'out_of_credits', 'upgrade_view', 'payment_start', 'payment_ok', 'client_error', 'api_error'].includes(t)
    );
    const includeAi = typeFilter.length === 0 || typeFilter.includes('ai');
    const includePipeline = typeFilter.length === 0 || typeFilter.includes('pipeline') || typeFilter.includes('application');

    if (includeEvents && hasEvents) {
      let eventNameFilter = '';
      const specificEventTypes = typeFilter.filter((t) => t !== 'event' && t !== 'ai' && t !== 'pipeline' && t !== 'application');
      if (specificEventTypes.length > 0 && !typeFilter.includes('event')) {
        params.push(specificEventTypes);
        eventNameFilter = `AND e.name = ANY($${params.length}::text[])`;
      }
      branches.push(`
        (SELECT
           e.at,
           'event:' || e.id::text AS k,
           e.user_id,
           u.email,
           e.name AS type,
           CASE
             WHEN e.name = 'search' THEN 'Search' || COALESCE(': ' || (e.props->>'query'), ': ' || (e.props->>'q'), '')
             WHEN e.name = 'job_view' THEN 'Job view: ' || COALESCE((SELECT left(j.title, 80) || ' · ' || j.company FROM jobs j WHERE j.id = CASE WHEN e.props->>'job_id' ~ '^[0-9a-f-]{36}$' THEN (e.props->>'job_id')::uuid END), CASE WHEN e.props->>'job_id' ~ '^[0-9a-f-]{36}$' THEN 'job removed' ELSE 'job not recorded' END)
             WHEN e.name = 'apply_click' THEN 'Apply click: ' || COALESCE((SELECT left(j.title, 80) || ' · ' || j.company FROM jobs j WHERE j.id = CASE WHEN e.props->>'job_id' ~ '^[0-9a-f-]{36}$' THEN (e.props->>'job_id')::uuid END), CASE WHEN e.props->>'job_id' ~ '^[0-9a-f-]{36}$' THEN 'job removed' ELSE 'job not recorded' END)
             WHEN e.name = 'client_error' THEN 'Client error: ' || COALESCE(e.props->>'message', '')
             WHEN e.name = 'api_error' THEN 'API error: ' || COALESCE(e.route, '') || ' (' || COALESCE(e.status::text, '') || ')'
             ELSE 'Event: ' || e.name
           END AS summary,
           e.status::text AS status,
           CASE WHEN e.user_id IS NULL THEN 'visitor' ELSE 'user' END AS actor,
           NULL::text AS feature, CASE WHEN e.props->>'job_id' ~ '^[0-9a-f-]{36}$' THEN e.props->>'job_id' END AS job_id
         FROM product_events e
         LEFT JOIN users u ON u.id = e.user_id
         WHERE ($1::timestamptz IS NULL OR (e.at, ('event:' || e.id::text) COLLATE "C") < ($1::timestamptz, $2::text COLLATE "C"))
           ${eventNameFilter} ${common('e.at', 'e.user_id', "COALESCE(e.status::text, '')", 'event')}
         ORDER BY e.at DESC, e.id DESC
         LIMIT $3)
      `);
    }

    if (includeAi) {
      branches.push(`
        (SELECT
           r.created_at AS at,
           'ai:' || r.id::text AS k,
           r.user_id,
           u.email,
           'ai' AS type,
           'AI: ' || r.feature AS summary,
           r.status AS status,
           ${SCOPE_SQL} AS actor,
           r.feature AS feature, NULL::text AS job_id
         FROM ai_requests r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE ($1::timestamptz IS NULL OR (r.created_at, ('ai:' || r.id::text) COLLATE "C") < ($1::timestamptz, $2::text COLLATE "C"))
           ${showSystem ? '' : `AND ${SCOPE_SQL} = 'user'`} ${common('r.created_at', 'r.user_id', 'r.status', 'ai')}
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT $3)
      `);
    }

    if (includePipeline) {
      branches.push(`
        (SELECT
           p.updated_at AS at,
           'pipe:' || p.user_id::text || ':' || p.id AS k,
           p.user_id,
           u.email,
           'application' AS type,
           'Application: ' || p.status || COALESCE(' - ' || j.company, '') AS summary,
           p.status AS status,
           'user' AS actor,
           NULL::text AS feature, p.job_id::text AS job_id
         FROM user_pipeline p
         JOIN users u ON u.id = p.user_id
         LEFT JOIN jobs j ON j.id = p.job_id
         WHERE ($1::timestamptz IS NULL OR (p.updated_at, ('pipe:' || p.user_id::text || ':' || p.id) COLLATE "C") < ($1::timestamptz, $2::text COLLATE "C"))
           ${common('p.updated_at', 'p.user_id', 'p.status', 'other')}
         ORDER BY p.updated_at DESC, p.id DESC
         LIMIT $3)
      `);
    }

    // Sign-ins and payments live in their own tables (the per-user Activity tab shows them too).
    const mk = (type: string, at: string, id: string, uid: string, summary: string, status: string, from: string, extra: string) => `
        (SELECT x.at AS at, '${type}:' || x.id AS k, x.uid AS user_id, u.email, '${type}' AS type, ${summary} AS summary, ${status} AS status,
           'user' AS actor, NULL::text AS feature, NULL::text AS job_id
         FROM (SELECT ${at} AS at, ${id}::text AS id, ${uid} AS uid${extra} FROM ${from}) x
         JOIN users u ON u.id = x.uid
         WHERE ($1::timestamptz IS NULL OR (x.at, ('${type}:' || x.id) COLLATE "C") < ($1::timestamptz, $2::text COLLATE "C"))
           ${common('x.at', 'x.uid', status, 'other')}
         ORDER BY x.at DESC, x.id DESC LIMIT $3)`;
    if (typeFilter.length === 0 || typeFilter.includes('signin')) {
      branches.push(mk('signin', 'created_at', 'left(id, 16)', 'user_id', `'Signed in'`, `'ok'`, 'sessions', ''));
    }
    if (typeFilter.length === 0 || typeFilter.includes('payment')) {
      branches.push(mk('payment', 'issued_at', "'inv:' || id", 'user_id', `'Invoice ' || x.status`, 'x.status', 'invoices', ', status'));
    }

    if (branches.length === 0) {
      reply.header('Cache-Control', 'no-store');
      return { items: [], next: null };
    }

    const sql = `
      SELECT
        to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
        user_id,
        email,
        type,
        summary,
        status,
        actor,
        feature,
        job_id,
        k
      FROM (${branches.join(' UNION ALL ')}) unified
      ORDER BY at DESC, k COLLATE "C" DESC
      LIMIT $3
    `;

    const { rows } = await pool.query(sql, params);
    const items = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? `${items[items.length - 1].at}|${items[items.length - 1].k}` : null;

    reply.header('Cache-Control', 'no-store');
    return {
      items: items.map(({ at, user_id, email, type, summary, status, actor, feature, job_id }) => ({
        at,
        user_id,
        email,
        actor,
        type,
        summary,
        status,
        ...(job_id ? { job_id } : {}),
        ...(feature ? { feature_label: featureLabel(feature) } : {}),
      })),
      next: nextCursor,
    };
  });

  // Product metrics
  app.get('/v1/admin/metrics/product', async (request, reply) => {
    await requireAdmin(request);
    const hasEvents = await hasProductEvents();

    if (!metricsCache.data) {
      metricsCache.data = await computeProductMetrics(hasEvents);
      metricsCache.at = Date.now();
      reply.header('Cache-Control', 'no-store');
      return metricsCache.data;
    }

    if (Date.now() - metricsCache.at > 60_000 && !metricsCache.busy) {
      metricsCache.busy = true;
      computeProductMetrics(hasEvents)
        .then((fresh) => {
          metricsCache.data = fresh;
          metricsCache.at = Date.now();
        })
        .catch((err) => {
          request.log.error(err, 'Failed to refresh product metrics in background');
          metricsCache.at = Date.now() - 50_000;
        })
        .finally(() => {
          metricsCache.busy = false;
        });
    }

    reply.header('Cache-Control', 'no-store');
    return metricsCache.data;
  });

  // Visitor analytics summary
  app.get('/v1/admin/visitors', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as { days?: string };
    const rawDays = Number(q.days);
    const days = Math.min(Math.max(Number.isFinite(rawDays) && rawDays >= 1 ? Math.floor(rawDays) : 7, 1), 90);

    const hasEvents = await hasProductEvents();
    if (!hasEvents) {
      reply.header('Cache-Control', 'no-store');
      return {
        days,
        visitors: { today: 0, d7: 0, d30: 0 },
        funnel: [
          { step: 'visit', visitors: 0 },
          { step: 'search', visitors: 0 },
          { step: 'job_view', visitors: 0 },
          { step: 'upgrade_view', visitors: 0 },
          { step: 'signup', visitors: 0 },
        ],
        by_country: [],
        by_region: [],
        by_city: [],
        by_source: [],
      };
    }

    const [visitorsRes, funnelRes, countryRes, regionRes, cityRes, sourceRes] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(DISTINCT visitor_id) FILTER (WHERE at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS today,
          COUNT(DISTINCT visitor_id) FILTER (WHERE at >= now() - interval '7 days')::int AS d7,
          COUNT(DISTINCT visitor_id)::int AS d30
        FROM product_events
        WHERE visitor_id IS NOT NULL
          AND at >= now() - interval '30 days'
      `),

      pool.query(`
        SELECT
          COUNT(DISTINCT visitor_id) FILTER (WHERE name NOT IN ('api_error', 'client_error'))::int AS visit,
          COUNT(DISTINCT visitor_id) FILTER (WHERE name = 'search')::int AS search,
          COUNT(DISTINCT visitor_id) FILTER (WHERE name = 'job_view')::int AS job_view,
          COUNT(DISTINCT visitor_id) FILTER (WHERE name = 'upgrade_view')::int AS upgrade_view,
          (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND created_at >= now() - make_interval(days => $1))::int AS signup
        FROM product_events
        WHERE visitor_id IS NOT NULL
          AND at >= now() - make_interval(days => $1)
      `, [days]),

      pool.query(`
        SELECT
          country,
          COUNT(DISTINCT visitor_id)::int AS visitors,
          COUNT(*)::int AS events
        FROM product_events
        WHERE visitor_id IS NOT NULL
          AND country IS NOT NULL
          AND at >= now() - make_interval(days => $1)
        GROUP BY country
        ORDER BY visitors DESC, events DESC, country ASC
        LIMIT 100
      `, [days]),

      pool.query(`
        SELECT
          country,
          region,
          COUNT(DISTINCT visitor_id)::int AS visitors
        FROM product_events
        WHERE visitor_id IS NOT NULL
          AND region IS NOT NULL
          AND at >= now() - make_interval(days => $1)
        GROUP BY country, region
        ORDER BY visitors DESC, country ASC, region ASC
        LIMIT 25
      `, [days]),

      pool.query(`
        SELECT
          country,
          region,
          city,
          COUNT(DISTINCT visitor_id)::int AS visitors
        FROM product_events
        WHERE visitor_id IS NOT NULL
          AND city IS NOT NULL
          AND at >= now() - make_interval(days => $1)
        GROUP BY country, region, city
        ORDER BY visitors DESC, country ASC, region ASC, city ASC
        LIMIT 25
      `, [days]),
      // Sources: visitors = each visitor's first visit in the window, by utm_source (else referring host, else direct) and campaign.
      // Signups come from the users table (their first-touch columns, 'unknown' when none was sent), not from joining events:
      // a signup event rarely carried the visitor id, and an account is the thing being counted.
      pool.query(`
        WITH first_visit AS (
          SELECT DISTINCT ON (visitor_id) visitor_id,
            COALESCE(NULLIF(props->>'utm_source', ''), NULLIF(props->>'ref_host', ''), 'direct') AS source,
            COALESCE(NULLIF(props->>'utm_medium', ''), '') AS medium,
            COALESCE(NULLIF(props->>'utm_campaign', ''), '') AS campaign
          FROM product_events
          WHERE name = 'visit' AND visitor_id IS NOT NULL AND at >= now() - make_interval(days => $1::int)
          ORDER BY visitor_id, at ASC
        ),
        v AS (SELECT source, medium, campaign, COUNT(*)::int AS visitors FROM first_visit GROUP BY 1, 2, 3),
        s AS (
          SELECT COALESCE(signup_source, 'unknown') AS source, COALESCE(signup_medium, '') AS medium,
            COALESCE(signup_campaign, '') AS campaign, COUNT(*)::int AS signups
          FROM users WHERE deleted_at IS NULL AND created_at >= now() - make_interval(days => $1::int) GROUP BY 1, 2, 3
        )
        SELECT source, medium, campaign, COALESCE(v.visitors, 0)::int AS visitors, COALESCE(s.signups, 0)::int AS signups
        FROM v FULL JOIN s USING (source, medium, campaign)
        ORDER BY COALESCE(v.visitors, 0) + COALESCE(s.signups, 0) DESC, source LIMIT 50
      `, [days]),
    ]);

    const vRow = visitorsRes.rows[0] ?? { today: 0, d7: 0, d30: 0 };
    const fRow = funnelRes.rows[0] ?? { visit: 0, search: 0, job_view: 0, upgrade_view: 0, signup: 0 };

    reply.header('Cache-Control', 'no-store');
    return {
      days,
      visitors: {
        today: vRow.today ?? 0,
        d7: vRow.d7 ?? 0,
        d30: vRow.d30 ?? 0,
      },
      funnel: [
        { step: 'visit', visitors: fRow.visit ?? 0 },
        { step: 'search', visitors: fRow.search ?? 0 },
        { step: 'job_view', visitors: fRow.job_view ?? 0 },
        { step: 'upgrade_view', visitors: fRow.upgrade_view ?? 0 },
        { step: 'signup', visitors: fRow.signup ?? 0 },
      ],
      by_country: countryRes.rows.map((r) => ({
        country: r.country,
        visitors: Number(r.visitors),
        events: Number(r.events),
      })),
      by_region: regionRes.rows.map((r) => ({
        country: r.country,
        region: r.region,
        visitors: Number(r.visitors),
      })),
      by_city: cityRes.rows.map((r) => ({
        country: r.country,
        region: r.region,
        city: r.city,
        visitors: Number(r.visitors),
      })),
      by_source: sourceRes.rows.map((r) => ({ source: r.source, medium: r.medium, campaign: r.campaign, visitors: Number(r.visitors), signups: Number(r.signups) })),
    };
  });
}
