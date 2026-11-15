import type { AiCostRow, AiCostTotals } from './api';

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
