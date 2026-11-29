import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { requireAdmin } from './admin';
import { estimateCost, featureLabel, type PriceTable, PRICING_NOTE, SCOPE_SQL } from './aiPricing';
import { loadSettings } from './costSettings';
import { SaasError } from './session';

/**
 * Read-only AI cost reporting over ai_requests (tokens in / out / thought, model, feature, user, status). Costs are
 * ESTIMATES (aiPricing.ts). Every row carries `scope`: 'system' (no user, embeddings, enrichment) or 'user'.
 * GET /v1/admin/ai-cost?days=30&group=model|feature|user|day|model_feature
 * GET /v1/admin/ai-cost/per-operation?days=30      cost of ONE evaluate / tailor / ...
 * GET /v1/admin/ai-cost/per-user?days=30&limit=50
 */
const GROUP_SQL: Record<string, [string, string]> = {
  model: [`COALESCE(r.model, '-')`, 'NULL'],
  feature: ['r.feature', 'NULL'],
  user: [`COALESCE(u.email, '(system)')`, 'r.user_id::text'],
  day: [`to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')`, 'NULL'],
  model_feature: [`COALESCE(r.model, '-')`, 'r.feature'],
};

export interface Slice { key: string; key2: string | null; scope: 'system' | 'user'; model: string | null; requests: number; ok: number; failed: number; in: number; out: number; thought: number }
interface Acc { key: string; key2: string | null; scope: 'system' | 'user'; requests: number; ok: number; failed: number; in: number; out: number; thought: number; cost: number; unpriced: boolean; unpricedRequests: number }

const days = (v: unknown) => Math.min(Math.max(Number(v) || 30, 1), 365);
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const round1 = (n: number) => Math.round(n * 10) / 10;

function add(a: Acc, s: Slice, prices: PriceTable): void {
  a.requests += s.requests; a.ok += s.ok; a.failed += s.failed; a.in += s.in; a.out += s.out; a.thought += s.thought;
  const c = estimateCost(prices, s.model, s.in, s.out, s.thought);
  if (c === null) { a.unpriced = true; a.unpricedRequests += s.requests; } else a.cost += c;
}
const blank = (key: string, key2: string | null, scope: 'system' | 'user'): Acc =>
  ({ key, key2, scope, requests: 0, ok: 0, failed: 0, in: 0, out: 0, thought: 0, cost: 0, unpriced: false, unpricedRequests: 0 });

function shape(a: Acc) {
  const per = (n: number) => (a.ok ? round1(n / a.ok) : 0);
  return {
    requests: a.requests, ok: a.ok, failed: a.failed, in: a.in, out: a.out, thought: a.thought, total: a.in + a.out + a.thought,
    avg_in: per(a.in), avg_out: per(a.out), avg_thought: per(a.thought),
    cost_usd: a.unpriced ? null : round6(a.cost),
    avg_cost_usd_per_ok: a.unpriced || !a.ok ? null : round6(a.cost / a.ok),
  };
}
const totalsOf = (a: Acc) => ({
  requests: a.requests, ok: a.ok, failed: a.failed, in: a.in, out: a.out, thought: a.thought, total: a.in + a.out + a.thought,
  // the priced part only (null when nothing was priced); unpriced_requests says how many requests had no known price
  cost_usd: a.cost === 0 && a.unpriced ? null : round6(a.cost), unpriced_requests: a.unpricedRequests,
});

/** Pure: folds (key, scope, model) slices into the report body. The cost of a row with any unpriced model is null. */
export function fold(slices: Slice[], group: string, prices: PriceTable, limit = 500) {
  const rows = new Map<string, Acc>(), total = blank('', null, 'user'), by: Record<'system' | 'user', Acc> = { system: blank('', null, 'system'), user: blank('', null, 'user') };
  for (const s of slices) {
    const k = `${s.key}\u0000${s.key2 ?? ''}\u0000${s.scope}`;
    let a = rows.get(k);
    if (!a) rows.set(k, (a = blank(s.key, s.key2, s.scope)));
    add(a, s, prices); add(total, s, prices); add(by[s.scope], s, prices);
  }
  const featureOf = (a: Acc) => (group === 'feature' ? a.key : group === 'model_feature' ? a.key2 : null);
  const out = [...rows.values()]
    .sort(group === 'day' ? (x, y) => (x.key < y.key ? 1 : x.key > y.key ? -1 : 0) : (x, y) => (y.unpriced ? 0 : y.cost) - (x.unpriced ? 0 : x.cost) || y.requests - x.requests)
    .slice(0, limit)
    .map((a) => ({
      key: a.key, ...(a.key2 !== null ? { key2: a.key2 } : {}), scope: a.scope, ...(featureOf(a) ? { feature_label: featureLabel(featureOf(a)) } : {}), ...shape(a),
    }));
  return { totals: totalsOf(total), totals_by_scope: { system: totalsOf(by.system), user: totalsOf(by.user) }, rows: out, pricing_note: PRICING_NOTE };
}

const TOKENS = `COUNT(*)::int AS requests, COUNT(*) FILTER (WHERE r.status = 'ok')::int AS ok, COUNT(*) FILTER (WHERE r.status <> 'ok')::int AS failed,
       COALESCE(SUM(r.tokens_in), 0)::float AS "in", COALESCE(SUM(r.tokens_out), 0)::float AS "out", COALESCE(SUM(r.thought_tokens), 0)::float AS thought`;

export async function adminAiCostRoutes(app: FastifyInstance) {
  app.get('/v1/admin/ai-cost', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as Record<string, string | undefined>;
    const group = q.group ?? 'model';
    const g = GROUP_SQL[group];
    if (!g) throw new SaasError(400, 'invalid_input', '`group` must be model, feature, user, day or model_feature.');
    const { rows } = await pool.query(
      `SELECT ${g[0]} AS key, ${g[1]} AS key2, ${SCOPE_SQL} AS scope, r.model, ${TOKENS}
       FROM ai_requests r LEFT JOIN users u ON u.id = r.user_id
       WHERE r.created_at >= now() - make_interval(days => $1)
       GROUP BY 1, 2, 3, 4`, [days(q.days)]
    );
    reply.header('Cache-Control', 'no-store');
    return fold(rows as Slice[], group, (await loadSettings()).model_prices);
  });

  // The cost of ONE successful call of each feature on each model.
  app.get('/v1/admin/ai-cost/per-operation', async (request, reply) => {
    await requireAdmin(request);
    const { rows } = await pool.query(
      `SELECT r.feature, r.model, ${SCOPE_SQL} AS scope, COUNT(*)::int AS count,
              COALESCE(AVG(r.tokens_in), 0)::float AS avg_in, COALESCE(AVG(r.tokens_out), 0)::float AS avg_out,
              COALESCE(AVG(r.thought_tokens), 0)::float AS avg_thought,
              COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY COALESCE(r.tokens_in, 0) + COALESCE(r.tokens_out, 0) + COALESCE(r.thought_tokens, 0)), 0)::float AS p95_total_tokens
       FROM ai_requests r
       WHERE r.status = 'ok' AND r.created_at >= now() - make_interval(days => $1)
       GROUP BY 1, 2, 3 ORDER BY count DESC`, [days((request.query as { days?: string }).days)]
    );
    const prices = (await loadSettings()).model_prices;
    reply.header('Cache-Control', 'no-store');
    return rows.map((r) => {
      const c = estimateCost(prices, r.model, r.avg_in, r.avg_out, r.avg_thought);
      return {
        feature: r.feature, feature_label: featureLabel(r.feature), model: r.model, scope: r.scope, count: r.count,
        avg_in: round1(r.avg_in), avg_out: round1(r.avg_out), avg_thought: round1(r.avg_thought),
        avg_cost_usd: c === null ? null : round6(c), p95_total_tokens: Math.round(r.p95_total_tokens),
      };
    });
  });

  app.get('/v1/admin/ai-cost/per-user', async (request, reply) => {
    await requireAdmin(request);
    const q = request.query as { days?: string; limit?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 500);
    const { rows } = await pool.query(
      `SELECT r.user_id, u.email, r.model, ${TOKENS}
       FROM ai_requests r JOIN users u ON u.id = r.user_id
       WHERE r.created_at >= now() - make_interval(days => $1) AND r.feature <> 'embed' AND r.feature NOT LIKE 'enrich%'
       GROUP BY 1, 2, 3`, [days(q.days)]
    );
    const prices = (await loadSettings()).model_prices;
    const byUser = new Map<string, Acc & { email: string | null }>();
    for (const r of rows) {
      let a = byUser.get(r.user_id);
      if (!a) byUser.set(r.user_id, (a = { ...blank(r.user_id, null, 'user'), email: r.email }));
      add(a, r as Slice, prices);
    }
    reply.header('Cache-Control', 'no-store');
    return [...byUser.values()]
      .sort((x, y) => (y.unpriced ? 0 : y.cost) - (x.unpriced ? 0 : x.cost) || y.requests - x.requests)
      .slice(0, limit)
      .map((a) => ({
        user_id: a.key, email: a.email, scope: 'user' as const, requests: a.requests, in: a.in, out: a.out, thought: a.thought, total: a.in + a.out + a.thought,
        cost_usd: a.unpriced ? null : round6(a.cost),
      }));
  });
}
