import type { FastifyInstance } from 'fastify';
import { isValidUuid } from '../app';
import { featureLabel } from './aiPricing';
import { pool } from '../db';
import { audit, requireAdmin } from './admin';
import { getSubscription } from './billing';
import { SaasError } from './session';
import { openBreakers } from './gemini-pool';

/** More of the owner's area: growth numbers, revoking a granted pass, CSV exports. Same access rules as admin.ts. */

// A cell that starts with = + - @ is a formula in a spreadsheet; the apostrophe keeps it text.
const cell = (v: unknown) => {
  if (v == null) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (cols: string[], rows: Record<string, unknown>[]) =>
  [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n') + '\n';

const dateParam = (v: unknown, name: string) => {
  if (v === undefined || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new SaasError(400, 'invalid_input', `\`${name}\` must be an ISO date.`);
  return d;
};
const GROUPS: Record<string, string> = {
  user: `COALESCE(u.email, '(system)')`, model: `COALESCE(r.model, '-')`, feature: 'r.feature', day: `to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
};

export async function adminExtraRoutes(app: FastifyInstance) {
  // Token and latency usage of the AI calls, grouped. Metadata only (ai_requests never holds content).
  app.get('/v1/admin/ai-usage', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as Record<string, string | undefined>;
    const to = dateParam(q.to, 'to') ?? new Date();
    const from = dateParam(q.from, 'from') ?? new Date(to.getTime() - 7 * 86_400_000);
    const group = GROUPS[q.group ?? 'user'];
    if (!group) throw new SaasError(400, 'invalid_input', '`group` must be user, model, feature or day.');
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 500);
    const { rows } = await pool.query(
      `SELECT ${group} AS "group", COUNT(*)::int AS requests, COUNT(*) FILTER (WHERE r.status = 'ok')::int AS ok,
              COUNT(*) FILTER (WHERE r.status <> 'ok')::int AS failed,
              COALESCE(SUM(r.tokens_in), 0)::float AS tokens_in, COALESCE(SUM(r.tokens_out), 0)::float AS tokens_out,
              COALESCE(SUM(r.thought_tokens), 0)::float AS thought_tokens,
              COALESCE(SUM(COALESCE(r.credits_q::float / 4,
                CASE
                  WHEN r.status <> 'ok' THEN 0
                  WHEN r.feature = 'ai_tailor' THEN 1.0
                  WHEN r.feature IN ('ai_evaluate', 'ai_drafts', 'ai_resume_import') THEN 0.5
                  WHEN r.feature IN ('draft_answer', 'autofill_map') THEN 0.25
                  ELSE 0
                END
              )), 0)::float AS credits, COALESCE(SUM(r.cost_usd), 0)::float AS cost_usd,
              (percentile_cont(0.5) WITHIN GROUP (ORDER BY r.latency_ms))::float AS p50_latency_ms,
              (percentile_cont(0.95) WITHIN GROUP (ORDER BY r.latency_ms))::float AS p95_latency_ms,
              COALESCE(COUNT(*) FILTER (WHERE r.attempts > 1)::float / NULLIF(COUNT(*) FILTER (WHERE r.attempts IS NOT NULL), 0), 0)::float AS fallback_rate
       FROM ai_requests r LEFT JOIN users u ON u.id = r.user_id
       WHERE r.created_at >= $1 AND r.created_at < $2
       GROUP BY 1 ORDER BY ${q.group === 'day' ? '1 DESC' : 'requests DESC'} LIMIT $3`,
      [from, to, limit]
    );
    reply.header('Cache-Control', 'no-store');
    // `group=feature` rows also carry the display name (background_match is "Ranking (background)")
    const groups = q.group === 'feature' ? rows.map((r) => ({ ...r, feature_label: featureLabel(r.group) })) : rows;
    return { from, to, group: q.group ?? 'user', groups, open_breakers: openBreakers() };
  });

  // One user's AI requests, filtered and paged, for the admin user page.
  app.get('/v1/admin/users/:id/ai-requests', async (request, reply) => {
    await requireAdmin(request);
    const id = (request.params as { id: string }).id;
    if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'No such user.');
    const q = request.query as Record<string, string | undefined>;
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const { rows } = await pool.query(
      `SELECT feature, model,
              COALESCE(credits_q::float / 4,
                CASE
                  WHEN status <> 'ok' THEN 0
                  WHEN feature = 'ai_tailor' THEN 1.0
                  WHEN feature IN ('ai_evaluate', 'ai_drafts', 'ai_resume_import') THEN 0.5
                  WHEN feature IN ('draft_answer', 'autofill_map') THEN 0.25
                  ELSE 0
                END
              )::float AS credits,
              credits_q, status, cost_usd::float AS cost_usd, tokens_in, tokens_out, thought_tokens, latency_ms,
              attempts, models_tried, error_code, created_at
       FROM ai_requests WHERE user_id = $1 AND ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR feature = $3)
       ORDER BY created_at DESC LIMIT $4 OFFSET $5`,
      [id, q.status || null, q.feature || null, limit + 1, offset]
    );
    reply.header('Cache-Control', 'no-store');
    return { requests: rows.slice(0, limit).map((r) => ({ ...r, feature_label: featureLabel(r.feature) })), has_more: rows.length > limit };
  });

  app.get('/v1/admin/growth', async (request, reply) => {
    await requireAdmin(request);
    const [signups, active, paid, mrr] = await Promise.all([
      pool.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day,
           (SELECT COUNT(*)::int FROM users u WHERE u.deleted_at IS NULL AND u.created_at::date = d) AS signups
         FROM generate_series(current_date - 29, current_date, '1 day') d ORDER BY d`
      ),
      pool.query(
        `SELECT COUNT(DISTINCT s.user_id) FILTER (WHERE s.last_seen_at > now() - interval '7 days')::int AS d7,
                COUNT(DISTINCT s.user_id) FILTER (WHERE s.last_seen_at > now() - interval '30 days')::int AS d30
         FROM sessions s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL`
      ),
      pool.query(
        `SELECT (SELECT COUNT(*)::int FROM users WHERE deleted_at IS NULL) AS users,
                (SELECT COUNT(DISTINCT s.user_id)::int FROM subscriptions s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL
                 WHERE s.provider <> 'admin' AND s.status <> 'created') AS ever_paid`
      ),
      // Rupees a month from live provider-paid subscriptions (admin passes cost nothing); quarter/year spread over their months.
      pool.query(
        `SELECT COALESCE(SUM(CASE interval WHEN 'quarter' THEN amount / 3.0 WHEN 'year' THEN amount / 12.0 ELSE amount END), 0)::float AS mrr,
                COUNT(*)::int AS paying
         FROM subscriptions WHERE provider <> 'admin' AND currency = 'INR' AND status IN ('active', 'past_due') AND current_period_end > now()`
      ),
    ]);
    const { users, ever_paid } = paid.rows[0];
    reply.header('Cache-Control', 'no-store');
    return {
      signups_by_day: signups.rows, active_7d: active.rows[0].d7, active_30d: active.rows[0].d30,
      users, ever_paid, conversion_pct: users ? Math.round((ever_paid / users) * 1000) / 10 : 0,
      paying: mrr.rows[0].paying, mrr_inr: Math.round(mrr.rows[0].mrr),
    };
  });

  // Ends a pass the owner granted (provider 'admin' only: a paid subscription is the user's and the provider's to cancel).
  app.delete('/v1/admin/users/:id/pass/:subId', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { id, subId } = request.params as { id: string; subId: string };
    if (!isValidUuid(id) || !isValidUuid(subId)) throw new SaasError(404, 'not_found', 'Not found.');
    const r = await pool.query(
      `UPDATE subscriptions SET status = 'canceled', current_period_end = LEAST(current_period_end, now()), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND provider = 'admin' AND status = 'active' RETURNING plan`, [subId, id]
    );
    if (!r.rowCount) throw new SaasError(404, 'not_found', 'No such active admin pass for that user.');
    await audit(admin, 'revoke_pass', id, { subscription_id: subId, plan: r.rows[0].plan });
    reply.header('Cache-Control', 'no-store');
    return { ok: true, subscription: await getSubscription(id) };
  });

  app.get('/v1/admin/export/users.csv', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.name, u.sign_in_method, u.email_verified, u.created_at,
         (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen
       FROM users u WHERE u.deleted_at IS NULL ORDER BY u.created_at DESC LIMIT 100000`
    );
    await audit(admin, 'export_users', null, { rows: rows.length });
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="users.csv"').header('Cache-Control', 'no-store')
      .send(toCsv(['id', 'email', 'name', 'sign_in_method', 'email_verified', 'created_at', 'last_seen'], rows));
  });

  app.get('/v1/admin/export/payments.csv', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { rows } = await pool.query(
      `SELECT i.id, u.email, i.provider, i.amount::float AS amount, i.currency, i.status, i.issued_at
       FROM invoices i LEFT JOIN users u ON u.id = i.user_id ORDER BY i.issued_at DESC LIMIT 100000`
    );
    await audit(admin, 'export_payments', null, { rows: rows.length });
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="payments.csv"').header('Cache-Control', 'no-store')
      .send(toCsv(['id', 'email', 'provider', 'amount', 'currency', 'status', 'issued_at'], rows));
  });
}
