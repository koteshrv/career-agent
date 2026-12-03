import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { featureLabel, SCOPE_SQL } from './aiPricing';
import { requireAdmin } from './admin';
import { SaasError } from './session';

export interface ProductMetrics {
  dau: number;
  wau: number;
  mau: number;
  unsigned: {
    dau: number;
    wau: number;
    mau: number;
    raw_dau: number;
    raw_wau: number;
    raw_mau: number;
  };
  dau_series_30d: { day: string; users: number }[];
  unsigned_series_30d: { day: string; users: number }[];
  new_users_series_30d: { day: string; users: number }[];
  conversions_series_30d: { day: string; users: number }[];
  top_users_7d: {
    user_id: string;
    email: string | null;
    ai_requests: number;
    searches: number;
    applies: number;
    events: number;
  }[];
  retention: { cohort_day: string; size: number; d1: number | null; d7: number | null; d30: number | null }[];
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
  conversions: {
    total_users: number;
    signups_24h: number;
    signups_7d: number;
    signups_30d: number;
    ever_paid: number;
    paying_now: number;
    active_passes: number;
    mrr_inr: number;
    paid_30d: number;
    signup_to_paid_pct: number;
    visitor_to_signup_7d_pct: number | null;
    visitor_to_signup_30d_pct: number | null;
    engaged_visitors_7d: number;
    engaged_visitors_30d: number;
    referral_redemptions_7d: number;
    referral_redemptions_30d: number;
    funnel_30d: {
      visitors: number;
      signups: number;
      profile_done: number;
      first_search: number;
      first_apply: number;
      first_ai: number;
      paid: number;
    };
    signups_by_method_30d: { method: string; users: number; paid: number }[];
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

async function productEventCapabilities(): Promise<{ hasEvents: boolean; hasVisitor: boolean }> {
  const { rows } = await pool.query(`
    SELECT
      to_regclass('public.product_events') IS NOT NULL AS has_events,
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'product_events' AND column_name = 'visitor_id'
      ) AS has_visitor
  `);
  return {
    hasEvents: Boolean(rows[0]?.has_events),
    hasVisitor: Boolean(rows[0]?.has_visitor),
  };
}

async function hasProductEvents(): Promise<boolean> {
  return (await productEventCapabilities()).hasEvents;
}

const PAID_USER_EXISTS = (alias: string) => `(
  EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = ${alias}.id AND s.provider <> 'admin' AND s.status <> 'created')
  OR EXISTS (SELECT 1 FROM invoices i WHERE i.user_id = ${alias}.id AND i.provider <> 'admin' AND i.status = 'paid')
)`;

const PASSIVE_EVENTS = `('visit', 'api_error', 'client_error')`;
const ERROR_EVENTS = `('api_error', 'client_error')`;

async function computeProductMetrics(caps: { hasEvents: boolean; hasVisitor: boolean }): Promise<ProductMetrics> {
  const { hasEvents, hasVisitor } = caps;
  const eventsSubquery = hasEvents
    ? `SELECT user_id, at, name FROM product_events WHERE user_id IS NOT NULL AND COALESCE(props->>'feature', '') <> 'background_match'`  // the cron's own ranking is not the user being active
    : `SELECT NULL::uuid AS user_id, NULL::timestamptz AS at, ''::text AS name WHERE false`;

  const emptySeries = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 86400_000);
    return { day: d.toISOString().slice(0, 10), users: 0 };
  });

  const [
    activeUsersRow,
    dauSeries,
    newUsersSeries,
    topUsers,
    retention,
    funnel,
    aiMetrics,
    conversionRow,
    funnel30Row,
    method30Rows,
    conversionsSeries,
    unsignedStats,
    unsignedSeries,
  ] = await Promise.all([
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
        CASE WHEN c.cohort_day <= current_date - 1
          THEN ROUND(COUNT(DISTINCT c.user_id) FILTER (WHERE a.act_day = c.cohort_day + 1)::numeric / NULLIF(COUNT(DISTINCT c.user_id), 0), 3)::float
        END AS d1,
        CASE WHEN c.cohort_day <= current_date - 7
          THEN ROUND(COUNT(DISTINCT c.user_id) FILTER (WHERE a.act_day = c.cohort_day + 7)::numeric / NULLIF(COUNT(DISTINCT c.user_id), 0), 3)::float
        END AS d7,
        CASE WHEN c.cohort_day <= current_date - 30
          THEN ROUND(COUNT(DISTINCT c.user_id) FILTER (WHERE a.act_day = c.cohort_day + 30)::numeric / NULLIF(COUNT(DISTINCT c.user_id), 0), 3)::float
        END AS d30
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

    pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM users WHERE deleted_at IS NULL) AS total_users,
        (SELECT COUNT(*)::int FROM users WHERE deleted_at IS NULL AND created_at > now() - interval '24 hours') AS signups_24h,
        (SELECT COUNT(*)::int FROM users WHERE deleted_at IS NULL AND created_at > now() - interval '7 days') AS signups_7d,
        (SELECT COUNT(*)::int FROM users WHERE deleted_at IS NULL AND created_at > now() - interval '30 days') AS signups_30d,
        (SELECT COUNT(*)::int FROM users u WHERE u.deleted_at IS NULL AND ${PAID_USER_EXISTS('u')}) AS ever_paid,
        (SELECT COUNT(DISTINCT s.user_id)::int FROM subscriptions s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL
         WHERE s.provider <> 'admin' AND s.status IN ('active', 'past_due') AND s.current_period_end > now()) AS paying_now,
        (SELECT COUNT(DISTINCT s.user_id)::int FROM subscriptions s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL
         WHERE s.provider = 'admin' AND s.status = 'active' AND s.current_period_end > now()) AS active_passes,
        (SELECT COALESCE(SUM(CASE interval WHEN 'quarter' THEN amount / 3.0 WHEN 'year' THEN amount / 12.0 ELSE amount END), 0)::float
         FROM subscriptions WHERE provider <> 'admin' AND currency = 'INR' AND status IN ('active', 'past_due') AND current_period_end > now()) AS mrr_inr,
        (SELECT COUNT(DISTINCT uid)::int FROM (
          SELECT s.user_id AS uid FROM subscriptions s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL
          WHERE s.provider <> 'admin' AND s.status <> 'created' AND s.created_at > now() - interval '30 days'
          UNION
          SELECT i.user_id AS uid FROM invoices i JOIN users u ON u.id = i.user_id AND u.deleted_at IS NULL
          WHERE i.provider <> 'admin' AND i.status = 'paid' AND i.issued_at > now() - interval '30 days'
        ) p) AS paid_30d,
        (SELECT COUNT(*)::int FROM referral_redemptions WHERE redeemed_at > now() - interval '7 days') AS referral_redemptions_7d,
        (SELECT COUNT(*)::int FROM referral_redemptions WHERE redeemed_at > now() - interval '30 days') AS referral_redemptions_30d
    `),

    pool.query(`
      WITH recent_signups AS (
        SELECT id FROM users WHERE deleted_at IS NULL AND created_at > now() - interval '30 days'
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
        ))::int AS first_ai,
        COUNT(*) FILTER (WHERE ${PAID_USER_EXISTS('s')})::int AS paid
      FROM recent_signups s
    `),

    pool.query(`
      SELECT
        COALESCE(NULLIF(u.sign_in_method, ''), 'unknown') AS method,
        COUNT(*)::int AS users,
        COUNT(*) FILTER (WHERE ${PAID_USER_EXISTS('u')})::int AS paid
      FROM users u
      WHERE u.deleted_at IS NULL AND u.created_at > now() - interval '30 days'
      GROUP BY 1
      ORDER BY users DESC, method ASC
    `),

    pool.query(`
      WITH days AS (
        SELECT generate_series(current_date - 29, current_date, '1 day')::date AS day
      ),
      first_paid AS (
        SELECT user_id, MIN(at)::date AS day FROM (
          SELECT s.user_id, s.created_at AS at FROM subscriptions s WHERE s.user_id IS NOT NULL AND s.provider <> 'admin' AND s.status <> 'created'
          UNION ALL
          SELECT i.user_id, i.issued_at AS at FROM invoices i WHERE i.user_id IS NOT NULL AND i.provider <> 'admin' AND i.status = 'paid'
        ) p
        JOIN users u ON u.id = p.user_id AND u.deleted_at IS NULL
        GROUP BY user_id
      )
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COUNT(fp.user_id)::int AS users
      FROM days d
      LEFT JOIN first_paid fp ON fp.day = d.day
      GROUP BY d.day
      ORDER BY d.day
    `),

    hasVisitor ? pool.query(`
      WITH v24 AS (
        SELECT visitor_id,
          BOOL_AND(user_id IS NULL) AS unsigned_only,
          COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS})::int AS active_ev,
          COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS})::int AS non_err_ev
        FROM product_events
        WHERE visitor_id IS NOT NULL AND at > now() - interval '24 hours'
        GROUP BY visitor_id
      ),
      v7 AS (
        SELECT visitor_id,
          BOOL_AND(user_id IS NULL) AS unsigned_only,
          COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS})::int AS active_ev,
          COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS})::int AS non_err_ev
        FROM product_events
        WHERE visitor_id IS NOT NULL AND at > now() - interval '7 days'
        GROUP BY visitor_id
      ),
      v30 AS (
        SELECT visitor_id,
          BOOL_AND(user_id IS NULL) AS unsigned_only,
          COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS})::int AS active_ev,
          COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS})::int AS non_err_ev
        FROM product_events
        WHERE visitor_id IS NOT NULL AND at > now() - interval '30 days'
        GROUP BY visitor_id
      )
      SELECT
        (SELECT COUNT(*) FILTER (WHERE unsigned_only AND (active_ev > 0 OR non_err_ev >= 2))::int FROM v24) AS dau,
        (SELECT COUNT(*) FILTER (WHERE unsigned_only AND (active_ev > 0 OR non_err_ev >= 2))::int FROM v7) AS wau,
        (SELECT COUNT(*) FILTER (WHERE unsigned_only AND (active_ev > 0 OR non_err_ev >= 2))::int FROM v30) AS mau,
        (SELECT COUNT(*) FILTER (WHERE unsigned_only)::int FROM v24) AS raw_dau,
        (SELECT COUNT(*) FILTER (WHERE unsigned_only)::int FROM v7) AS raw_wau,
        (SELECT COUNT(*) FILTER (WHERE unsigned_only)::int FROM v30) AS raw_mau,
        (SELECT COUNT(*) FILTER (WHERE active_ev > 0 OR non_err_ev >= 2)::int FROM v7) AS engaged_all_7d,
        (SELECT COUNT(*) FILTER (WHERE active_ev > 0 OR non_err_ev >= 2)::int FROM v30) AS engaged_all_30d
    `) : Promise.resolve({ rows: [{ dau: 0, wau: 0, mau: 0, raw_dau: 0, raw_wau: 0, raw_mau: 0, engaged_all_7d: 0, engaged_all_30d: 0 }] }),

    hasVisitor ? pool.query(`
      WITH days AS (
        SELECT generate_series(current_date - 29, current_date, '1 day')::date AS day
      ),
      daily_unsigned AS (
        SELECT at::date AS day, visitor_id
        FROM product_events
        WHERE visitor_id IS NOT NULL AND at >= current_date - 29
        GROUP BY at::date, visitor_id
        HAVING BOOL_AND(user_id IS NULL)
          AND (COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS}) > 0 OR COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS}) >= 2)
      )
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COUNT(u.visitor_id)::int AS users
      FROM days d
      LEFT JOIN daily_unsigned u ON u.day = d.day
      GROUP BY d.day
      ORDER BY d.day
    `) : Promise.resolve({ rows: emptySeries }),
  ]);

  const dauWauMau = activeUsersRow.rows[0] ?? { dau: 0, wau: 0, mau: 0 };
  const funnelRow = funnel.rows[0] ?? { signups: 0, profile_done: 0, first_search: 0, first_apply: 0, first_ai: 0 };
  const aiRow = aiMetrics.rows[0] ?? { requests: 0, failed: 0, failure_rate: 0, out_of_credits: 0 };
  const cRow = conversionRow.rows[0] ?? {};
  const f30 = funnel30Row.rows[0] ?? { signups: 0, profile_done: 0, first_search: 0, first_apply: 0, first_ai: 0, paid: 0 };
  const uRow = unsignedStats.rows[0] ?? { dau: 0, wau: 0, mau: 0, raw_dau: 0, raw_wau: 0, raw_mau: 0, engaged_all_7d: 0, engaged_all_30d: 0 };

  const totalUsers = cRow.total_users ?? 0;
  const everPaid = cRow.ever_paid ?? 0;
  const signups7d = cRow.signups_7d ?? 0;
  const signups30d = cRow.signups_30d ?? 0;
  const engaged7d = uRow.engaged_all_7d ?? 0;
  const engaged30d = uRow.engaged_all_30d ?? 0;

  return {
    dau: dauWauMau.dau,
    wau: dauWauMau.wau,
    mau: dauWauMau.mau,
    unsigned: {
      dau: uRow.dau ?? 0,
      wau: uRow.wau ?? 0,
      mau: uRow.mau ?? 0,
      raw_dau: uRow.raw_dau ?? 0,
      raw_wau: uRow.raw_wau ?? 0,
      raw_mau: uRow.raw_mau ?? 0,
    },
    dau_series_30d: dauSeries.rows,
    unsigned_series_30d: unsignedSeries.rows,
    new_users_series_30d: newUsersSeries.rows,
    conversions_series_30d: conversionsSeries.rows,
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
    conversions: {
      total_users: totalUsers,
      signups_24h: cRow.signups_24h ?? 0,
      signups_7d: signups7d,
      signups_30d: signups30d,
      ever_paid: everPaid,
      paying_now: cRow.paying_now ?? 0,
      active_passes: cRow.active_passes ?? 0,
      mrr_inr: Math.round(cRow.mrr_inr ?? 0),
      paid_30d: cRow.paid_30d ?? 0,
      signup_to_paid_pct: totalUsers > 0 ? Math.round((everPaid / totalUsers) * 1000) / 10 : 0,
      visitor_to_signup_7d_pct: engaged7d > 0 ? Math.round((signups7d / engaged7d) * 1000) / 10 : null,
      visitor_to_signup_30d_pct: engaged30d > 0 ? Math.round((signups30d / engaged30d) * 1000) / 10 : null,
      engaged_visitors_7d: engaged7d,
      engaged_visitors_30d: engaged30d,
      referral_redemptions_7d: cRow.referral_redemptions_7d ?? 0,
      referral_redemptions_30d: cRow.referral_redemptions_30d ?? 0,
      funnel_30d: {
        visitors: engaged30d,
        signups: f30.signups ?? 0,
        profile_done: f30.profile_done ?? 0,
        first_search: f30.first_search ?? 0,
        first_apply: f30.first_apply ?? 0,
        first_ai: f30.first_ai ?? 0,
        paid: f30.paid ?? 0,
      },
      signups_by_method_30d: method30Rows.rows,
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
    const caps = await productEventCapabilities();

    if (!metricsCache.data) {
      metricsCache.data = await computeProductMetrics(caps);
      metricsCache.at = Date.now();
      reply.header('Cache-Control', 'no-store');
      return metricsCache.data;
    }

    if (Date.now() - metricsCache.at > 60_000 && !metricsCache.busy) {
      metricsCache.busy = true;
      computeProductMetrics(caps)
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

    const caps = await productEventCapabilities();
    if (!caps.hasEvents || !caps.hasVisitor) {
      reply.header('Cache-Control', 'no-store');
      return {
        days,
        visitors: { today: 0, d7: 0, d30: 0 },
        engaged_visitors: { today: 0, d7: 0, d30: 0 },
        funnel: [
          { step: 'visit', visitors: 0 },
          { step: 'search', visitors: 0 },
          { step: 'job_view', visitors: 0 },
          { step: 'upgrade_view', visitors: 0 },
          { step: 'signup', visitors: 0 },
        ],
        conversion_funnel: { engaged: 0, apply_click: 0, paid: 0 },
        by_country: [],
        by_region: [],
        by_city: [],
        by_source: [],
        by_effective_source: [],
        by_landing: [],
        by_method: [],
      };
    }

    const [visitorsRes, engagedRes, funnelRes, countryRes, regionRes, cityRes, sourceRes, effectiveSourceRes, landingRes, methodRes] = await Promise.all([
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
        WITH vt AS (
          SELECT visitor_id FROM product_events
          WHERE visitor_id IS NOT NULL AND at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
          GROUP BY visitor_id
          HAVING COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS}) > 0 OR COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS}) >= 2
        ),
        v7 AS (
          SELECT visitor_id FROM product_events
          WHERE visitor_id IS NOT NULL AND at >= now() - interval '7 days'
          GROUP BY visitor_id
          HAVING COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS}) > 0 OR COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS}) >= 2
        ),
        v30 AS (
          SELECT visitor_id FROM product_events
          WHERE visitor_id IS NOT NULL AND at >= now() - interval '30 days'
          GROUP BY visitor_id
          HAVING COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS}) > 0 OR COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS}) >= 2
        )
        SELECT
          (SELECT COUNT(*)::int FROM vt) AS today,
          (SELECT COUNT(*)::int FROM v7) AS d7,
          (SELECT COUNT(*)::int FROM v30) AS d30
      `),

      pool.query(`
        WITH win AS (
          SELECT visitor_id, name FROM product_events
          WHERE visitor_id IS NOT NULL AND at >= now() - make_interval(days => $1)
        ),
        engaged_v AS (
          SELECT visitor_id FROM win
          GROUP BY visitor_id
          HAVING COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS}) > 0 OR COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS}) >= 2
        )
        SELECT
          (SELECT COUNT(DISTINCT visitor_id) FILTER (WHERE name NOT IN ${ERROR_EVENTS})::int FROM win) AS visit,
          (SELECT COUNT(*)::int FROM engaged_v) AS engaged,
          (SELECT COUNT(DISTINCT visitor_id) FILTER (WHERE name = 'search')::int FROM win) AS search,
          (SELECT COUNT(DISTINCT visitor_id) FILTER (WHERE name = 'job_view')::int FROM win) AS job_view,
          (SELECT COUNT(DISTINCT visitor_id) FILTER (WHERE name = 'apply_click')::int FROM win) AS apply_click,
          (SELECT COUNT(DISTINCT visitor_id) FILTER (WHERE name = 'upgrade_view')::int FROM win) AS upgrade_view,
          (SELECT COUNT(*)::int FROM users WHERE deleted_at IS NULL AND created_at >= now() - make_interval(days => $1)) AS signup,
          (SELECT COUNT(*)::int FROM users u WHERE u.deleted_at IS NULL AND u.created_at >= now() - make_interval(days => $1) AND ${PAID_USER_EXISTS('u')}) AS paid
      `, [days]),

      pool.query(`
        WITH by_cv AS (
          SELECT
            country,
            visitor_id,
            COUNT(*)::int AS events,
            (COUNT(*) FILTER (WHERE name NOT IN ${PASSIVE_EVENTS}) > 0 OR COUNT(*) FILTER (WHERE name NOT IN ${ERROR_EVENTS}) >= 2) AS is_engaged
          FROM product_events
          WHERE visitor_id IS NOT NULL AND country IS NOT NULL AND at >= now() - make_interval(days => $1)
          GROUP BY country, visitor_id
        )
        SELECT
          country,
          COUNT(*)::int AS visitors,
          COUNT(*) FILTER (WHERE is_engaged)::int AS engaged,
          COALESCE(SUM(events), 0)::int AS events
        FROM by_cv
        GROUP BY country
        ORDER BY engaged DESC, visitors DESC, events DESC, country ASC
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

      // Raw first-touch sources (kept compatible with signup-attribution contract).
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

      // Effective acquisition channel: enriches direct/unknown/invite signups using referral_redemptions -> referral_links.
      pool.query(`
        WITH uwin AS (
          SELECT
            u.id,
            u.signup_source,
            u.signup_medium,
            u.signup_campaign,
            rl.kind AS invite_kind,
            NULLIF(rl.note, '') AS invite_note,
            rl.code AS invite_code,
            (
              EXISTS (SELECT 1 FROM user_profiles up WHERE up.user_id = u.id)
              OR EXISTS (SELECT 1 FROM resumes r WHERE r.user_id = u.id)
              OR EXISTS (SELECT 1 FROM ai_requests ar WHERE ar.user_id = u.id)
              OR EXISTS (SELECT 1 FROM saved_searches ss WHERE ss.user_id = u.id)
            ) AS activated,
            ${PAID_USER_EXISTS('u')} AS paid
          FROM users u
          LEFT JOIN referral_redemptions rr ON rr.user_id = u.id
          LEFT JOIN referral_links rl ON rl.id = rr.link_id
          WHERE u.deleted_at IS NULL AND u.created_at >= now() - make_interval(days => $1::int)
        )
        SELECT
          CASE
            WHEN invite_kind = 'admin' AND (signup_source IS NULL OR signup_source IN ('direct', 'unknown', 'invite'))
              THEN 'invite: ' || COALESCE(invite_note, invite_code)
            WHEN invite_kind = 'user' AND (signup_source IS NULL OR signup_source IN ('direct', 'unknown', 'invite'))
              THEN 'friend invite'
            ELSE COALESCE(NULLIF(signup_source, ''), 'unknown')
          END AS channel,
          COALESCE(NULLIF(signup_source, ''), 'unknown') AS raw_source,
          COALESCE(invite_note, CASE WHEN invite_kind = 'user' THEN 'friend invite' END, '') AS invite_note,
          COUNT(*)::int AS signups,
          COUNT(*) FILTER (WHERE activated)::int AS activated,
          COUNT(*) FILTER (WHERE paid)::int AS paid
        FROM uwin
        GROUP BY 1, 2, 3
        ORDER BY signups DESC, paid DESC, channel ASC
        LIMIT 30
      `, [days]),

      pool.query(`
        SELECT
          COALESCE(NULLIF(u.signup_landing, ''), '(not recorded)') AS landing,
          COUNT(*)::int AS signups,
          COUNT(*) FILTER (WHERE ${PAID_USER_EXISTS('u')})::int AS paid
        FROM users u
        WHERE u.deleted_at IS NULL AND u.created_at >= now() - make_interval(days => $1::int)
        GROUP BY 1
        ORDER BY signups DESC, landing ASC
        LIMIT 20
      `, [days]),

      pool.query(`
        SELECT
          COALESCE(NULLIF(u.sign_in_method, ''), 'unknown') AS method,
          COUNT(*)::int AS signups,
          COUNT(*) FILTER (WHERE ${PAID_USER_EXISTS('u')})::int AS paid
        FROM users u
        WHERE u.deleted_at IS NULL AND u.created_at >= now() - make_interval(days => $1::int)
        GROUP BY 1
        ORDER BY signups DESC, method ASC
      `, [days]),
    ]);

    const vRow = visitorsRes.rows[0] ?? { today: 0, d7: 0, d30: 0 };
    const eRow = engagedRes.rows[0] ?? { today: 0, d7: 0, d30: 0 };
    const fRow = funnelRes.rows[0] ?? { visit: 0, engaged: 0, search: 0, job_view: 0, apply_click: 0, upgrade_view: 0, signup: 0, paid: 0 };

    reply.header('Cache-Control', 'no-store');
    return {
      days,
      visitors: {
        today: vRow.today ?? 0,
        d7: vRow.d7 ?? 0,
        d30: vRow.d30 ?? 0,
      },
      engaged_visitors: {
        today: eRow.today ?? 0,
        d7: eRow.d7 ?? 0,
        d30: eRow.d30 ?? 0,
      },
      funnel: [
        { step: 'visit', visitors: fRow.visit ?? 0 },
        { step: 'search', visitors: fRow.search ?? 0 },
        { step: 'job_view', visitors: fRow.job_view ?? 0 },
        { step: 'upgrade_view', visitors: fRow.upgrade_view ?? 0 },
        { step: 'signup', visitors: fRow.signup ?? 0 },
      ],
      conversion_funnel: {
        engaged: fRow.engaged ?? 0,
        apply_click: fRow.apply_click ?? 0,
        paid: fRow.paid ?? 0,
      },
      by_country: countryRes.rows.map((r) => ({
        country: r.country,
        visitors: Number(r.visitors),
        engaged: Number(r.engaged),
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
      by_effective_source: effectiveSourceRes.rows.map((r) => ({
        channel: r.channel,
        raw_source: r.raw_source,
        invite_note: r.invite_note,
        signups: Number(r.signups),
        activated: Number(r.activated),
        paid: Number(r.paid),
      })),
      by_landing: landingRes.rows.map((r) => ({
        landing: r.landing,
        signups: Number(r.signups),
        paid: Number(r.paid),
      })),
      by_method: methodRes.rows.map((r) => ({
        method: r.method,
        signups: Number(r.signups),
        paid: Number(r.paid),
      })),
    };
  });
}
