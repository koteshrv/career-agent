/**
 * In-process API metrics: per route template, the last 24 h in 5-minute buckets (a ring), with a latency histogram.
 * Lost on restart (`since` says so); one process serves the API, so no sharing is needed.
 */
const BUCKET_MS = 300_000, BUCKETS = 288;
const EDGES = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000]; // ms upper bounds; one more bucket above
interface Stat { n: number; e4: number; e5: number; h: Uint32Array }
const ring: { id: number; routes: Map<string, Stat> }[] = Array.from({ length: BUCKETS }, () => ({ id: -1, routes: new Map() }));
export const metricsStart = Date.now();

export function recordResponse(route: string, status: number, ms: number, now = Date.now()): void {
  const id = Math.floor(now / BUCKET_MS), slot = ring[id % BUCKETS];
  if (slot.id !== id) { slot.id = id; slot.routes.clear(); }
  let s = slot.routes.get(route);
  if (!s) slot.routes.set(route, (s = { n: 0, e4: 0, e5: 0, h: new Uint32Array(EDGES.length + 1) }));
  s.n++;
  if (status >= 500) s.e5++; else if (status >= 400) s.e4++;
  let i = 0;
  while (i < EDGES.length && ms > EDGES[i]) i++;
  s.h[i]++;
}

/** Approximate percentile: the upper edge of the histogram bucket holding it (the top bucket reports the last edge). */
function pct(h: Uint32Array, total: number, p: number): number {
  if (!total) return 0;
  const want = Math.ceil(total * p);
  let acc = 0;
  for (let i = 0; i < h.length; i++) { acc += h[i]; if (acc >= want) return EDGES[Math.min(i, EDGES.length - 1)]; }
  return EDGES[EDGES.length - 1];
}

export function snapshot(windowMin: number, now = Date.now()) {
  const nowId = Math.floor(now / BUCKET_MS), from = nowId - Math.ceil(windowMin / 5) + 1;
  const agg = new Map<string, Stat>();
  const all = new Uint32Array(EDGES.length + 1);
  for (const b of ring) {
    if (b.id < from || b.id > nowId) continue;
    for (const [route, s] of b.routes) {
      let a = agg.get(route);
      if (!a) agg.set(route, (a = { n: 0, e4: 0, e5: 0, h: new Uint32Array(EDGES.length + 1) }));
      a.n += s.n; a.e4 += s.e4; a.e5 += s.e5;
      s.h.forEach((c, i) => { a!.h[i] += c; all[i] += c; });
    }
  }
  const routes = [...agg].map(([route, s]) => ({
    route, count: s.n, errors4xx: s.e4, errors5xx: s.e5, p50_ms: pct(s.h, s.n, 0.5), p95_ms: pct(s.h, s.n, 0.95),
  })).sort((a, b) => b.count - a.count);
  const count = routes.reduce((n, r) => n + r.count, 0);
  return {
    window: windowMin,
    routes,
    totals: { count, errors5xx: routes.reduce((n, r) => n + r.errors5xx, 0), p95_ms: pct(all, count, 0.95) },
    since: new Date(Math.max(metricsStart, from * BUCKET_MS)).toISOString(),
  };
}
