import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { audit, requireAdmin } from './admin';
import { blankPrice, type ModelPrice, type PriceTable, seedPrices } from './aiPricing';
import { SaasError } from './session';

/**
 * Owner-editable cost settings (table cost_settings, migration 0085), read by the cost reports (adminAiCost.ts, adminCostSummary.ts).
 *   model_prices: { "<model>": { in_per_m, out_per_m, thinking_per_m|null, cached_in_per_m|null, currency:'USD', note } }
 *   fixed_costs:  [ { id, name, monthly_amount, currency:'USD'|'INR', category:'compute'|'jd_pulling'|'other', note } ]
 *   fx:           { usd_inr }  (an estimate the owner keeps current)
 * Nothing is written until the owner saves: until then model_prices is the seeded list (aiPricing.seedPrices), fixed_costs
 * is empty and fx is DEFAULT_FX. Every PUT is audited (admin_audit action `update_cost_settings`, before/after of the keys sent).
 */
export interface FixedCost { id: string; name: string; monthly_amount: number; currency: 'USD' | 'INR'; category: 'compute' | 'jd_pulling' | 'other'; note: string | null }
export interface Settings { model_prices: PriceTable; fixed_costs: FixedCost[]; fx: { usd_inr: number } }

export const DEFAULT_FX = 88; // INR per USD, a rough estimate; the owner edits it
export const MAX_ENTRIES = 200;
const KEYS = ['model_prices', 'fixed_costs', 'fx'] as const;
const CATEGORIES = ['compute', 'jd_pulling', 'other'] as const;

export class SettingsError extends Error {}
const bad = (m: string): never => { throw new SettingsError(m); };

const num = (v: unknown, what: string, opts: { nullable?: boolean; min?: number; max?: number } = {}): number | null => {
  if (v === null || v === undefined) return opts.nullable ? null : bad(`${what} is required.`);
  if (typeof v !== 'number' || !Number.isFinite(v) || v < (opts.min ?? 0)) return bad(`${what} must be a non-negative number.`);
  if (v > (opts.max ?? 1e9)) return bad(`${what} is too large.`);
  return v;
};
const str = (v: unknown, what: string, max: number, required = false): string | null => {
  if (v === null || v === undefined || v === '') return required ? bad(`${what} is required.`) : null;
  if (typeof v !== 'string') return bad(`${what} must be text.`);
  return v.trim().slice(0, max) || (required ? bad(`${what} is required.`) : null);
};
const obj = (v: unknown, what: string): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${what} must be an object.`);

/** Pure: validates a PUT body (any subset of the three keys) and returns the cleaned subset. Throws SettingsError. */
export function validateSettings(body: unknown): Partial<Settings> {
  const b = obj(body, 'body');
  for (const k of Object.keys(b)) if (!(KEYS as readonly string[]).includes(k)) bad(`Unknown key "${k}".`);
  const out: Partial<Settings> = {};
  if (b.model_prices !== undefined) {
    const mp = obj(b.model_prices, 'model_prices');
    if (Object.keys(mp).length > MAX_ENTRIES) bad(`model_prices has more than ${MAX_ENTRIES} entries.`);
    const prices: PriceTable = {};
    for (const [model, raw] of Object.entries(mp)) {
      if (model.length > 100) bad('A model id is longer than 100 characters.');
      const name = str(model, 'model id', 100, true)!;
      const e = obj(raw, `model_prices.${name}`);
      if (e.currency !== undefined && e.currency !== 'USD') bad(`model_prices.${name}.currency must be USD.`);
      prices[name] = {
        in_per_m: num(e.in_per_m, `${name} in_per_m`, { nullable: true }),
        out_per_m: num(e.out_per_m, `${name} out_per_m`, { nullable: true }),
        thinking_per_m: num(e.thinking_per_m, `${name} thinking_per_m`, { nullable: true }),
        cached_in_per_m: num(e.cached_in_per_m, `${name} cached_in_per_m`, { nullable: true }),
        currency: 'USD', note: str(e.note, `${name} note`, 300),
      };
    }
    out.model_prices = prices;
  }
  if (b.fixed_costs !== undefined) {
    if (!Array.isArray(b.fixed_costs)) bad('fixed_costs must be a list.');
    const list = b.fixed_costs as unknown[];
    if (list.length > MAX_ENTRIES) bad(`fixed_costs has more than ${MAX_ENTRIES} entries.`);
    const seen = new Set<string>();
    out.fixed_costs = list.map((raw, i) => {
      const e = obj(raw, `fixed_costs[${i}]`);
      const id = str(e.id, 'id', 60) ?? `fc_${randomUUID().slice(0, 8)}`;
      if (seen.has(id)) bad(`fixed_costs has the id "${id}" twice.`);
      seen.add(id);
      if (e.currency !== 'USD' && e.currency !== 'INR') bad(`fixed_costs[${i}].currency must be USD or INR.`);
      if (!(CATEGORIES as readonly unknown[]).includes(e.category)) bad(`fixed_costs[${i}].category must be compute, jd_pulling or other.`);
      return {
        id, name: str(e.name, `fixed_costs[${i}].name`, 100, true)!, monthly_amount: num(e.monthly_amount, `fixed_costs[${i}].monthly_amount`)!,
        currency: e.currency as 'USD' | 'INR', category: e.category as FixedCost['category'], note: str(e.note, `fixed_costs[${i}].note`, 300),
      };
    });
  }
  if (b.fx !== undefined) {
    const fx = obj(b.fx, 'fx');
    const rate = num(fx.usd_inr, 'fx.usd_inr', { min: 0.0001, max: 10_000 })!;
    out.fx = { usd_inr: rate };
  }
  return out;
}

/** Pure: stored rows over the defaults; models seen in ai_requests without a stored entry show as unpriced ("set price"). */
export function mergeSettings(stored: Partial<Settings>, seen: string[] = []): Settings {
  const model_prices: PriceTable = { ...(stored.model_prices ?? seedPrices()) };
  for (const m of seen) if (!model_prices[m]) model_prices[m] = blankPrice();
  return { model_prices, fixed_costs: stored.fixed_costs ?? [], fx: stored.fx ?? { usd_inr: DEFAULT_FX } };
}

async function stored(): Promise<Partial<Settings>> {
  const { rows } = await pool.query<{ key: string; value: unknown }>(`SELECT key, value FROM cost_settings`);
  const out: Record<string, unknown> = {};
  for (const r of rows) if ((KEYS as readonly string[]).includes(r.key)) out[r.key] = r.value;
  return out as Partial<Settings>;
}

export async function loadSettings(seen: string[] = []): Promise<Settings> {
  return mergeSettings(await stored(), seen);
}

export async function adminCostSettingsRoutes(app: FastifyInstance) {
  app.get('/v1/admin/cost-settings', async (request, reply) => {
    await requireAdmin(request);
    const { rows: seen } = await pool.query<{ model: string; requests_30d: number }>(
      `SELECT model, count(*)::int AS requests_30d FROM ai_requests
       WHERE model IS NOT NULL AND created_at >= now() - interval '30 days' GROUP BY model ORDER BY 2 DESC`
    );
    reply.header('Cache-Control', 'no-store');
    return { ...(await loadSettings(seen.map((s) => s.model))), models_seen: seen };
  });

  app.put('/v1/admin/cost-settings', async (request, reply) => {
    const admin = await requireAdmin(request);
    let next: Partial<Settings>;
    try { next = validateSettings(request.body); } catch (err) {
      if (err instanceof SettingsError) throw new SaasError(400, 'invalid_input', err.message);
      throw err;
    }
    const keys = Object.keys(next) as (keyof Settings)[];
    if (keys.length === 0) throw new SaasError(400, 'invalid_input', 'Send at least one of model_prices, fixed_costs, fx.');
    const before = await stored();
    for (const k of keys) {
      await pool.query(
        `INSERT INTO cost_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [k, JSON.stringify(next[k]), admin.email]
      );
    }
    await audit(admin, 'update_cost_settings', null, {
      keys, before: Object.fromEntries(keys.map((k) => [k, before[k] ?? null])), after: Object.fromEntries(keys.map((k) => [k, next[k]])),
    });
    reply.header('Cache-Control', 'no-store');
    return loadSettings();
  });
}

export type { ModelPrice };
