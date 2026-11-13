/**
 * Pure helpers for scripts/calibrate-rank-all.ts: build the free / Pro Rank all lists from per-job scores, and compare an
 * ordering with AI labels. No I/O, no profile data; tested by test/calib-lib.pure.test.ts.
 */
import { diversify } from '../src/saas/diversify.ts';

export interface Scored {
  id: string; gk: string; co: string; t: string; ca: number;
  /** The score shown and sorted on (with the embedding bonus in Pro). */
  shown: number;
  /** The score the min_score gate looks at (no embedding bonus). */
  gate: number;
  /** Cosine similarity or null (the free path has none). */
  sim: number | null;
}

/** rank-worker's compareCandidates: shown, then match (the same number here), then similarity, newest, id. */
export const compare = (a: Scored, b: Scored) =>
  b.shown - a.shown || (b.sim ?? 0) - (a.sim ?? 0) || b.ca - a.ca || a.id.localeCompare(b.id);

/**
 * What a Rank all build keeps: rows that pass the gate (and score above 0), the best of each group, per-company cap, depth.
 * Returns ids best first. `inPool` restricts to the free worker's pool (undefined = the whole scope, as Pro).
 */
export function rankList(rows: Scored[], minScore: number, depth = 3000, perCompany = 5, inPool?: (r: Scored) => boolean): string[] {
  const best = new Map<string, Scored>();
  for (const r of rows) {
    if (inPool && !inPool(r)) continue;
    if (!(r.shown > 0 && r.gate >= minScore)) continue;
    const cur = best.get(r.gk);
    if (!cur || compare(r, cur) < 0) best.set(r.gk, r);
  }
  const sorted = [...best.values()].sort(compare);
  return diversify(sorted.map((r) => ({ ...r, company: r.co, title: r.t, similarity: r.sim })), depth, perCompany).map((r) => r.id);
}

/** Position (1-based) of each id in an ordering; ties are not possible. */
export const positions = (ids: string[]) => new Map(ids.map((id, i) => [id, i + 1]));

const rankAvg = (a: number[]) => {
  const idx = a.map((v, i) => [v, i] as const).sort((x, y) => x[0] - y[0]);
  const r = new Array<number>(a.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
};
export function spearman(x: number[], y: number[]): number {
  if (x.length < 3) return NaN;
  const a = rankAvg(x), b = rankAvg(y), n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let s = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i++) { s += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; }
  return va && vb ? s / Math.sqrt(va * vb) : NaN;
}
export const meanAbsDiff = (x: number[], y: number[]) => x.reduce((s, v, i) => s + Math.abs(v - y[i]), 0) / x.length;

/** How many of the first k of two orderings coincide. */
export const topOverlap = (a: string[], b: string[], k: number) => {
  const s = new Set(b.slice(0, k));
  return a.slice(0, k).filter((x) => s.has(x)).length;
};

/**
 * One stratum of a stratified sample: `n` labelled out of `size` jobs. A label's weight is size / n, so weighted counts
 * estimate counts over the whole scope (Horvitz-Thompson; jobs picked into several strata keep the first).
 */
export interface Labelled { id: string; ai: number; stratum: string; weight: number }

/** Estimated number of scope jobs with ai >= cut among those that satisfy `where`, from the weighted labels. */
export const estimateCount = (labels: Labelled[], cut: number, where: (l: Labelled) => boolean = () => true) =>
  labels.filter((l) => l.ai >= cut && where(l)).reduce((s, l) => s + l.weight, 0);

/** Share of labelled jobs (weighted) with ai >= cut among those that pass `where`. */
export const strongShare = (labels: Labelled[], cut: number, where: (l: Labelled) => boolean) => {
  const pool = labels.filter(where), w = pool.reduce((s, l) => s + l.weight, 0);
  return w ? pool.filter((l) => l.ai >= cut).reduce((s, l) => s + l.weight, 0) / w : NaN;
};

/** Mulberry32: a seeded PRNG so splits are reproducible. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffle<T>(a: T[], rand: () => number): T[] {
  const o = a.slice();
  for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; }
  return o;
}
/** `n` items of `a` chosen at random (seeded). */
export const pick = <T>(a: T[], n: number, rand: () => number) => shuffle(a, rand).slice(0, n);

// ---------------------------------------------------------------- label-only (proxy) metrics for the knob search

/** A labelled job with the score a variant gives it. `w` = how many scope jobs it stands for. */
export interface Judged { id: string; ai: number; w: number; stratum: string; shown: number; gate: number }

/** Weighted mid-rank in [0, 1]: the share of total weight strictly below, plus half the weight tied. */
function wRank(v: number[], w: number[]): number[] {
  const order = v.map((x, i) => i).sort((a, b) => v[a] - v[b]);
  const total = w.reduce((s, x) => s + x, 0), r = new Array<number>(v.length);
  let acc = 0;
  for (let i = 0; i < order.length;) {
    let j = i, tie = 0;
    while (j < order.length && v[order[j]] === v[order[i]]) tie += w[order[j++]];
    for (let k = i; k < j; k++) r[order[k]] = (acc + tie / 2) / total;
    acc += tie; i = j;
  }
  return r;
}
/** Population-weighted Spearman: the weighted Pearson correlation of the weighted mid-ranks. */
export function wSpearman(x: number[], y: number[], w: number[]): number {
  if (x.length < 3) return NaN;
  const a = wRank(x, w), b = wRank(y, w), W = w.reduce((s, v) => s + v, 0);
  const ma = a.reduce((s, v, i) => s + v * w[i], 0) / W, mb = b.reduce((s, v, i) => s + v * w[i], 0) / W;
  let s = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i++) { s += w[i] * (a[i] - ma) * (b[i] - mb); va += w[i] * (a[i] - ma) ** 2; vb += w[i] * (b[i] - mb) ** 2; }
  return va && vb ? s / Math.sqrt(va * vb) : NaN;
}

/**
 * Estimated scope-wide figures for a ranking by `shown` over the labelled jobs that pass `min` on `gate`: a job's population
 * rank is the weight of the listed jobs scoring above it (plus half its own). Ignores the one-per-group and per-company caps.
 */
export function proxyList(js: Judged[], min: number, cut: number, ks: number[]) {
  const listed = js.filter((j) => j.shown > 0 && j.gate >= min);
  const above = (j: Judged) => listed.reduce((s, o) => s + (o.shown > j.shown ? o.w : o.shown === j.shown && o !== j ? o.w / 2 : 0), 0) + j.w / 2;
  const rank = new Map(listed.map((j) => [j.id, above(j)]));
  const strong = js.filter((j) => j.ai >= cut).reduce((s, j) => s + j.w, 0);
  const out: Record<string, number> = { listed: listed.reduce((s, j) => s + j.w, 0), strong_total: strong };
  for (const k of ks) {
    const top = listed.filter((j) => rank.get(j.id)! <= k), tw = top.reduce((s, j) => s + j.w, 0);
    out[`recall${k}`] = strong ? top.filter((j) => j.ai >= cut).reduce((s, j) => s + j.w, 0) / strong : NaN;
    out[`meanAi${k}`] = tw ? top.reduce((s, j) => s + j.ai * j.w, 0) / tw : NaN;
  }
  return out;
}

/** Seeded split of labelled ids into train / test within each stratum; a stratum with one job goes to train. */
export function splitStrata<T extends { id: string; stratum: string }>(items: T[], testShare: number, rand: () => number) {
  const by = new Map<string, T[]>();
  for (const it of items) (by.get(it.stratum) ?? by.set(it.stratum, []).get(it.stratum)!).push(it);
  const train: T[] = [], test: T[] = [];
  for (const g of by.values()) {
    const s = shuffle(g, rand), nTest = g.length < 2 ? 0 : Math.max(1, Math.round(g.length * testShare));
    test.push(...s.slice(0, nTest)); train.push(...s.slice(nTest));
  }
  return { train, test };
}

/** Re-weights a subset so each stratum still stands for its whole population: weight = stratum population / subset size. */
export function reweight<T extends { stratum: string; w: number }>(full: T[], subset: T[]): T[] {
  const pop = new Map<string, number>(), n = new Map<string, number>();
  for (const f of full) pop.set(f.stratum, (pop.get(f.stratum) ?? 0) + f.w);
  for (const s of subset) n.set(s.stratum, (n.get(s.stratum) ?? 0) + 1);
  return subset.map((s) => ({ ...s, w: pop.get(s.stratum)! / n.get(s.stratum)! }));
}

/**
 * Population-weighted nDCG of ranking the labelled jobs by `shown`, with gain = max(ai - 50, 0) and the discount
 * 1 / log2(1 + rank / 50) (ranks are scope-wide, from the weights), so the first ~50 count in full and the tail fades.
 * 1 = the ranking puts the AI's favourites first; it moves smoothly with the ordering, unlike a count over a cut.
 */
export function wNdcg(js: Pick<Judged, 'ai' | 'w' | 'shown'>[]): number {
  const dcg = (order: typeof js) => {
    let rank = 0, s = 0;
    for (const j of order) { const mid = rank + j.w / 2; s += j.w * Math.max(j.ai - 50, 0) / Math.log2(1 + mid / 50); rank += j.w; }
    return s;
  };
  const ideal = dcg([...js].sort((a, b) => b.ai - a.ai));
  // ties in `shown` are ordered by the mean of their group, so a variant is not rewarded for the input order
  const groups = new Map<number, typeof js>();
  for (const j of js) (groups.get(j.shown) ?? groups.set(j.shown, []).get(j.shown)!).push(j);
  const ordered = [...groups.entries()].sort((a, b) => b[0] - a[0]).map(([, g]) => g);
  let rank = 0, s = 0;
  for (const g of ordered) {
    const W = g.reduce((t, j) => t + j.w, 0), mid = rank + W / 2;
    s += g.reduce((t, j) => t + j.w * Math.max(j.ai - 50, 0), 0) / Math.log2(1 + mid / 50); rank += W;
  }
  return ideal ? s / ideal : NaN;
}
