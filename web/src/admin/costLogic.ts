import type { AiCostRow, AiCostTotals, CostSettings, CostSettingsInput, CostSummary, FixedCategory, FixedCost, ModelPrice } from './api';

/** USD for an ESTIMATE: unknown model => null on the server, shown as "n/a", never "$0". */
export const usd = (n: number | null | undefined) => (n == null ? 'n/a' : n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(4)}`);

/** Rows for one scope ('all' keeps everything). Rows without a scope (older API) count as user. */
export const inScope = (rows: AiCostRow[], scope: 'all' | 'user' | 'system') => (scope === 'all' ? rows : rows.filter((r) => (r.scope ?? 'user') === scope));

/** One total per key (a day can come back once per scope). A cost is null only if every part is unknown. */
export function sumByKey(rows: AiCostRow[]): { key: string; requests: number; cost_usd: number | null }[] {
  const m = new Map<string, { key: string; requests: number; cost_usd: number | null }>();
  for (const r of rows) {
    const cur = m.get(r.key) ?? { key: r.key, requests: 0, cost_usd: null };
    cur.requests += r.requests;
    if (r.cost_usd != null) cur.cost_usd = (cur.cost_usd ?? 0) + r.cost_usd;
    m.set(r.key, cur);
  }
  return [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** Totals for the chosen scope: the server's split when it sends one, else summed from the rows. */
export function totalsFor(scope: 'all' | 'user' | 'system', all: AiCostTotals, split: Partial<Record<'system' | 'user', AiCostTotals>> | undefined, rows: AiCostRow[]): AiCostTotals {
  if (scope === 'all') return all;
  if (split?.[scope]) return split[scope]!;
  const t: AiCostTotals = { requests: 0, ok: 0, failed: 0, in: 0, out: 0, thought: 0, total: 0, cost_usd: null };
  for (const r of inScope(rows, scope)) {
    t.requests += r.requests; t.ok += r.ok; t.failed += r.failed; t.in += r.in; t.out += r.out; t.thought += r.thought; t.total += r.total;
    if (r.cost_usd != null) t.cost_usd = (t.cost_usd ?? 0) + r.cost_usd;
  }
  return t;
}

/** USD and INR together; an unknown amount is "n/a" in both, never 0. `fx` is the owner's USD to INR rate. */
export const inr = (usdAmt: number | null | undefined, fx: number) => {
  if (usdAmt == null || !(fx > 0)) return 'n/a';
  const n = usdAmt * fx;
  return n >= 100 ? `₹${Math.round(n).toLocaleString('en-IN')}` : `₹${n.toFixed(2)}`;
};
export const money = (usdAmt: number | null | undefined, fx: number) => (usdAmt == null ? 'n/a' : `${usd(usdAmt)} · ${inr(usdAmt, fx)}`);

/** The editable settings as text fields. Empty price = not set (null). */
export interface PriceDraft { model: string; inM: string; outM: string; thinkM: string; cachedM: string; note: string; seen: number }
export interface FixedDraft { id: string; name: string; amount: string; currency: 'USD' | 'INR'; category: FixedCategory; note: string }
export interface SettingsDraft { prices: PriceDraft[]; fixed: FixedDraft[]; fx: string }

const t = (n: number | null | undefined) => (n == null ? '' : String(n));

/** One price row per model known to the settings or seen in ai_requests (so a new model shows up as "set price"). */
export function toDraft(s: CostSettings): SettingsDraft {
  const seen = new Map(s.models_seen.map((m) => [m.model, m.requests_30d]));
  const names = [...new Set([...Object.keys(s.model_prices), ...seen.keys()])].sort();
  return {
    prices: names.map((model) => {
      const p = s.model_prices[model];
      return { model, inM: t(p?.in_per_m), outM: t(p?.out_per_m), thinkM: t(p?.thinking_per_m), cachedM: t(p?.cached_in_per_m), note: p?.note ?? '', seen: seen.get(model) ?? 0 };
    }),
    fixed: s.fixed_costs.map((f) => ({ id: f.id, name: f.name, amount: String(f.monthly_amount), currency: f.currency, category: f.category, note: f.note ?? '' })),
    fx: String(s.fx.usd_inr),
  };
}

/** A price is unset when input or output is empty: the API then leaves that model's cost out and lists it as unpriced. */
export const isUnpriced = (p: PriceDraft) => p.inM.trim() === '' || p.outM.trim() === '';

/** '' => null (when allowed); otherwise a finite number >= 0. */
function num0(s: string, nullable: boolean): number | null | undefined {
  const v = s.trim();
  if (v === '') return nullable ? null : undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export type Built = { ok: true; payload: CostSettingsInput } | { ok: false; error: string };

/** Validates the drafts the way the API will (non-negative finite numbers, names present) so a typo is caught before the PUT. */
export function buildPayload(d: SettingsDraft): Built {
  const model_prices: Record<string, ModelPrice> = {};
  for (const p of d.prices) {
    const [i, o, th, c] = [num0(p.inM, true), num0(p.outM, true), num0(p.thinkM, true), num0(p.cachedM, true)];
    if (i === undefined || o === undefined || th === undefined || c === undefined) return { ok: false, error: `${p.model}: prices must be numbers of 0 or more (leave empty if unknown).` };
    model_prices[p.model] = { in_per_m: i, out_per_m: o, thinking_per_m: th, cached_in_per_m: c, currency: 'USD', note: p.note.trim() || null };
  }
  const fixed_costs: FixedCost[] = [];
  for (const f of d.fixed) {
    const amt = num0(f.amount, false);
    if (!f.name.trim()) return { ok: false, error: 'Every fixed cost needs a name.' };
    if (amt == null) return { ok: false, error: `${f.name}: the monthly amount must be a number of 0 or more.` };
    fixed_costs.push({ id: f.id, name: f.name.trim(), monthly_amount: amt, currency: f.currency, category: f.category, note: f.note.trim() || null });
  }
  const fx = Number(d.fx);
  if (!Number.isFinite(fx) || fx <= 0) return { ok: false, error: 'The USD to INR rate must be a number above 0.' };
  return { ok: true, payload: { model_prices, fixed_costs, fx: { usd_inr: fx } } };
}

/** The four stacked daily segments, in draw order; `other` is whatever the API counted in total beyond them (ranking etc.). */
export const DAY_PARTS = [['ai_user_ops', 'User AI'], ['ai_enrichment', 'JD AI'], ['compute', 'Compute'], ['jd_pulling', 'JD pulling'], ['other', 'Other AI']] as const;
export type DayPart = (typeof DAY_PARTS)[number][0];
export function dayStack(d: CostSummary['daily'][number]): Record<DayPart, number> {
  const p = { ai_user_ops: d.ai_user_ops ?? 0, ai_enrichment: d.ai_enrichment ?? 0, compute: d.compute ?? 0, jd_pulling: d.jd_pulling ?? 0 };
  const sum = p.ai_user_ops + p.ai_enrichment + p.compute + p.jd_pulling;
  return { ...p, other: d.total != null ? Math.max(0, d.total - sum) : 0 };
}
