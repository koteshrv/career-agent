import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { requireAdmin } from './admin';
import { CLASS_SQL, type CostClass, estimateCost, featureLabel, type PriceTable } from './aiPricing';
import { loadSettings, type Settings } from './costSettings';

/**
 * GET /v1/admin/cost-summary?days=30: what the product costs, per user, per day, per month and per operation.
 * Everything is an ESTIMATE: AI = tokens x the owner's model prices (cost_settings), fixed costs = the owner's monthly
 * amounts prorated monthly_amount x days / 30 (INR converted at fx.usd_inr). A model without a price is excluded from the
 * totals and listed in `unpriced`, never counted as 0.
 */
export interface Slice {
  day: string; cls: CostClass; feature: string; model: string | null; requests: number; ok: number;
  in: number; out: number; thought: number; ok_in: number; ok_out: number; ok_thought: number;
}
export interface Counts { total: number; paying: number; active_period: number; active_month: number; active_by_day: Record<string, number> }

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const r1 = (n: number) => Math.round(n * 10) / 10;
const div = (a: number, b: number) => (b > 0 ? round6(a / b) : null);
const DAY = 86_400_000;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export const toUsd = (amount: number, currency: 'USD' | 'INR', usdInr: number) => (currency === 'INR' ? amount / usdInr : amount);
/** A monthly amount over `days` days: monthly x days / 30. */
export const prorate = (monthlyUsd: number, days: number) => (monthlyUsd * days) / 30;

/** Monthly fixed costs in USD by category. */
export function fixedMonthly(fixed: Settings['fixed_costs'], usdInr: number) {
  const m = { compute: 0, jd_pulling: 0, other: 0 };
  for (const f of fixed) m[f.category] += toUsd(f.monthly_amount, f.currency, usdInr);
  return m;
}

/** Month-to-date and projected month end. AI is extrapolated from the elapsed days; fixed costs accrue by elapsed / days-in-month. */
export function monthly(mtdAi: number, fixedMonthlyUsd: number, activeMonth: number, now: Date) {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const dim = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const elapsed = Math.min(Math.max((now.getTime() - start) / DAY, 1), dim); // ponytail: under a day elapsed counts as a day, so day-1 projections are rough
  const fixedMtd = (fixedMonthlyUsd * elapsed) / dim;
  const projected = (mtdAi / elapsed) * dim + fixedMonthlyUsd;
  return {
    month_to_date: round6(mtdAi + fixedMtd), projected_month_end: round6(projected), per_active_user_projected: div(projected, activeMonth),
  };
}

export function summarize(slices: Slice[], mtdSlices: Slice[], counts: Counts, s: Settings, days: number, now: Date) {
  const prices: PriceTable = s.model_prices;
  const unpricedReq = new Map<string, number>();
  const cost = (x: Slice, tin = x.in, tout = x.out, tth = x.thought) => estimateCost(prices, x.model, tin, tout, tth);
  const note = (x: Slice) => unpricedReq.set(x.model ?? '(unknown)', (unpricedReq.get(x.model ?? '(unknown)') ?? 0) + x.requests);

  const ai: Record<CostClass, number> = { user_ops: 0, enrichment: 0, other_system: 0 };
  const byDay = new Map<string, Record<CostClass, number>>();
  const byModel = new Map<string, { requests: number; in: number; out: number; thought: number; cost: number; priced: boolean }>();
  const byFeature = new Map<string, { cls: CostClass; requests: number; in: number; out: number; thought: number; cost: number; unpriced_requests: number }>();
  const byOp = new Map<string, { feature: string; model: string | null; count: number; in: number; out: number; thought: number; cost: number; priced: boolean }>();

  for (const x of slices) {
    const c = cost(x);
    if (c === null) note(x); else { ai[x.cls] += c; const d = byDay.get(x.day) ?? { user_ops: 0, enrichment: 0, other_system: 0 }; d[x.cls] += c; byDay.set(x.day, d); }
    const mk = x.model ?? '(unknown)';
    const m = byModel.get(mk) ?? { requests: 0, in: 0, out: 0, thought: 0, cost: 0, priced: true };
    m.requests += x.requests; m.in += x.in; m.out += x.out; m.thought += x.thought;
    if (c === null) m.priced = false; else m.cost += c;
    byModel.set(mk, m);
    const f = byFeature.get(x.feature) ?? { cls: x.cls, requests: 0, in: 0, out: 0, thought: 0, cost: 0, unpriced_requests: 0 };
    f.requests += x.requests; f.in += x.in; f.out += x.out; f.thought += x.thought;
    if (c === null) f.unpriced_requests += x.requests; else f.cost += c;
    byFeature.set(x.feature, f);
    if (x.ok > 0) {
      const ok = cost(x, x.ok_in, x.ok_out, x.ok_thought);
      const ok_k = `${x.feature}\u0000${mk}`;
      const o = byOp.get(ok_k) ?? { feature: x.feature, model: x.model, count: 0, in: 0, out: 0, thought: 0, cost: 0, priced: true };
      o.count += x.ok; o.in += x.ok_in; o.out += x.ok_out; o.thought += x.ok_thought;
      if (ok === null) o.priced = false; else o.cost += ok;
      byOp.set(ok_k, o);
    }
  }

  const fm = fixedMonthly(s.fixed_costs, s.fx.usd_inr);
  const fixed = { compute: prorate(fm.compute, days), jd_pulling: prorate(fm.jd_pulling, days), other: prorate(fm.other, days) };
  const aiTotal = ai.user_ops + ai.enrichment + ai.other_system;
  const total = aiTotal + fixed.compute + fixed.jd_pulling + fixed.other;
  const active = counts.active_period;

  // daily series: one entry per UTC day of the period, fixed costs spread evenly (monthly / 30)
  const dayRow = (day: string) => {
    const a = byDay.get(day) ?? { user_ops: 0, enrichment: 0, other_system: 0 };
    const compute = fm.compute / 30, jd = fm.jd_pulling / 30, other = fm.other / 30;
    const t = a.user_ops + a.enrichment + a.other_system + compute + jd + other;
    const users = counts.active_by_day[day] ?? 0;
    return {
      day, ai_user_ops: round6(a.user_ops), ai_enrichment: round6(a.enrichment), ai_other_system: round6(a.other_system),
      compute: round6(compute), jd_pulling: round6(jd), other: round6(other), total: round6(t), active_users: users, cost_per_active_user: div(t, users),
    };
  };
  const series = Array.from({ length: days }, (_, k) => dayRow(dayOf(new Date(now.getTime() - (days - 1 - k) * DAY))));

  const mtdAi = mtdSlices.reduce((n, x) => n + (cost(x) ?? 0), 0);
  const to = now, from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * DAY);
  const mo = monthly(mtdAi, fm.compute + fm.jd_pulling + fm.other, counts.active_month, now);

  return {
    period: { days, from: from.toISOString(), to: to.toISOString() },
    currency: 'USD' as const,
    fx: { usd_inr: s.fx.usd_inr },
    inr: {
      total: round6(total * s.fx.usd_inr), total_per_active_user: active ? round6((total * s.fx.usd_inr) / active) : null,
      month_to_date: round6(mo.month_to_date * s.fx.usd_inr), projected_month_end: round6(mo.projected_month_end * s.fx.usd_inr),
    },
    users: { total: counts.total, active_period: active, paying: counts.paying },
    totals: {
      ai_user_ops: round6(ai.user_ops), ai_enrichment: round6(ai.enrichment), ai_other_system: round6(ai.other_system),
      jd_pulling_fixed: round6(fixed.jd_pulling), compute_fixed: round6(fixed.compute), other_fixed: round6(fixed.other), total: round6(total),
    },
    per_user: {
      total_per_active_user: div(total, active), ai_per_active_user: div(aiTotal, active), compute_per_active_user: div(fixed.compute, active),
      total_per_registered_user: div(total, counts.total),
    },
    daily: series,
    monthly: mo,
    by_model: [...byModel].map(([model, m]) => ({ model, requests: m.requests, in: m.in, out: m.out, thought: m.thought, cost: m.priced ? round6(m.cost) : null }))
      .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.requests - a.requests),
    by_feature: [...byFeature].map(([feature, f]) => ({
      feature, feature_label: featureLabel(feature), class: f.cls, requests: f.requests, in: f.in, out: f.out, thought: f.thought,
      cost: round6(f.cost), unpriced_requests: f.unpriced_requests,
    })).sort((a, b) => b.cost - a.cost || b.requests - a.requests),
    by_operation: [...byOp.values()].map((o) => ({
      feature: o.feature, feature_label: featureLabel(o.feature), model: o.model, count: o.count, avg_cost: o.priced ? round6(o.cost / o.count) : null,
      avg_tokens_in: r1(o.in / o.count), avg_tokens_out: r1(o.out / o.count), avg_tokens_thought: r1(o.thought / o.count),
    })).sort((a, b) => b.count - a.count),
    unpriced: [...unpricedReq].map(([model, requests]) => ({ model, requests })).sort((a, b) => b.requests - a.requests),
    note: 'ESTIMATE: AI = tokens x your model prices; fixed costs = monthly amount x days / 30 (INR at fx.usd_inr). Unpriced models are excluded and listed in `unpriced`.',
  };
}

const SLICES = `to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, ${CLASS_SQL} AS cls, r.feature, r.model,
  COUNT(*)::int AS requests, COUNT(*) FILTER (WHERE r.status = 'ok')::int AS ok,
  COALESCE(SUM(r.tokens_in), 0)::float AS "in", COALESCE(SUM(r.tokens_out), 0)::float AS "out", COALESCE(SUM(r.thought_tokens), 0)::float AS thought,
  COALESCE(SUM(r.tokens_in) FILTER (WHERE r.status = 'ok'), 0)::float AS ok_in, COALESCE(SUM(r.tokens_out) FILTER (WHERE r.status = 'ok'), 0)::float AS ok_out,
  COALESCE(SUM(r.thought_tokens) FILTER (WHERE r.status = 'ok'), 0)::float AS ok_thought`;

// A user is active in a window on any signal: a product event, an AI call, a pipeline change or a session (the same rule as /v1/admin/live).
const ACTIVE = `SELECT user_id, at FROM (
    SELECT user_id, at FROM product_events WHERE user_id IS NOT NULL AND at >= $1
    UNION ALL SELECT user_id, created_at FROM ai_requests WHERE user_id IS NOT NULL AND feature <> 'background_match' AND created_at >= $1
    UNION ALL SELECT user_id, updated_at FROM user_pipeline WHERE updated_at >= $1
    UNION ALL SELECT user_id, last_seen_at FROM sessions WHERE last_seen_at >= $1
    UNION ALL SELECT user_id, created_at FROM sessions WHERE created_at >= $1
  ) s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL`;

export async function adminCostSummaryRoutes(app: FastifyInstance) {
  app.get('/v1/admin/cost-summary', async (request, reply) => {
    await requireAdmin(request);
    const days = Math.min(Math.max(Number((request.query as { days?: string }).days) || 30, 1), 365);
    const now = new Date();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * DAY);
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [settings, slices, mtd, active, activeMonth, perDay, users] = await Promise.all([
      loadSettings(),
      pool.query(`SELECT ${SLICES} FROM ai_requests r WHERE r.created_at >= $1 GROUP BY 1, 2, 3, 4`, [from]),
      pool.query(`SELECT ${SLICES} FROM ai_requests r WHERE r.created_at >= $1 GROUP BY 1, 2, 3, 4`, [monthStart]),
      pool.query(`SELECT count(DISTINCT user_id)::int AS n FROM (${ACTIVE}) a`, [from]),
      pool.query(`SELECT count(DISTINCT user_id)::int AS n FROM (${ACTIVE}) a`, [monthStart]),
      pool.query(`SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(DISTINCT user_id)::int AS n FROM (${ACTIVE}) a GROUP BY 1`, [from]),
      pool.query(
        `SELECT (SELECT count(*)::int FROM users WHERE deleted_at IS NULL) AS total,
                (SELECT count(DISTINCT user_id)::int FROM subscriptions WHERE status = 'active' AND current_period_end > now() AND provider <> 'admin') AS paying`
      ),
    ]);
    const counts: Counts = {
      total: users.rows[0].total, paying: users.rows[0].paying, active_period: active.rows[0].n, active_month: activeMonth.rows[0].n,
      active_by_day: Object.fromEntries(perDay.rows.map((r) => [r.day, r.n])),
    };
    reply.header('Cache-Control', 'no-store');
    return summarize(slices.rows as Slice[], mtd.rows as Slice[], counts, settings, days, now);
  });
}
