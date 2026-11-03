import type { FastifyInstance } from 'fastify';
import { isValidUuid } from '../app';
import { pool } from '../db';
import { audit, requireAdmin } from './admin';
import { getSubscription } from './billing';
import { SaasError } from './session';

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

export async function adminExtraRoutes(app: FastifyInstance) {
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
