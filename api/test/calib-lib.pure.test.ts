import { describe, expect, it } from 'vitest';
import { estimateCount, meanAbsDiff, positions, rankList, rng, shuffle, spearman, topOverlap, type Scored } from '../scripts/calib-lib.ts';

const row = (id: string, shown: number, o: Partial<Scored> = {}): Scored => ({ id, gk: id, co: `co-${id}`, t: `title ${id}`, ca: 0, shown, gate: shown, sim: null, ...o });

describe('rankList', () => {
  it('orders by score, drops rows under the gate, keeps the best of a group', () => {
    const rows = [row('a', 80), row('b', 90), row('c', 60), row('d', 85, { gk: 'b' }), row('e', 70)];
    expect(rankList(rows, 70)).toEqual(['b', 'a', 'e']);
  });
  it('gates on the score without the embedding bonus but sorts on the shown one', () => {
    const rows = [row('a', 75, { gate: 65 }), row('b', 72, { gate: 72 })];
    expect(rankList(rows, 70)).toEqual(['b']);
  });
  it('restricts to a pool', () => {
    expect(rankList([row('a', 90), row('b', 80)], 70, 3000, 5, (r) => r.id === 'b')).toEqual(['b']);
  });
});

describe('comparisons', () => {
  it('spearman: 1 for the same order, -1 for the reverse, handles ties', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
    expect(spearman([1, 1, 1, 1], [1, 2, 3, 4])).toBeNaN();
  });
  it('overlap, mean abs diff, positions', () => {
    expect(topOverlap(['a', 'b', 'c'], ['c', 'a', 'z'], 2)).toBe(1);
    expect(meanAbsDiff([1, 5], [2, 3])).toBe(1.5);
    expect(positions(['x', 'y']).get('y')).toBe(2);
  });
  it('estimateCount weights labels by stratum size', () => {
    const l = [{ id: 'a', ai: 90, stratum: 's', weight: 10 }, { id: 'b', ai: 50, stratum: 's', weight: 10 }, { id: 'c', ai: 85, stratum: 't', weight: 1 }];
    expect(estimateCount(l, 80)).toBe(11);
    expect(estimateCount(l, 80, (x) => x.id === 'c')).toBe(1);
  });
  it('rng is seeded and shuffle keeps the items', () => {
    expect(rng(1)()).toBe(rng(1)());
    expect(shuffle([1, 2, 3, 4, 5], rng(3)).sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

import { proxyList, reweight, splitStrata, wSpearman } from '../scripts/calib-lib.ts';
describe('label-only metrics', () => {
  it('wSpearman: perfect, reversed, and weight-sensitive', () => {
    expect(wSpearman([1, 2, 3, 4], [1, 2, 3, 4], [1, 1, 1, 1])).toBeCloseTo(1);
    expect(wSpearman([1, 2, 3, 4], [4, 3, 2, 1], [1, 5, 5, 1])).toBeCloseTo(-1);
    expect(wSpearman([1, 2, 3, 4], [1, 2, 4, 3], [1, 1, 1, 1])).toBeLessThan(1);
  });
  it('proxyList: population rank and recall under the gate', () => {
    const j = (id: string, ai: number, w: number, shown: number, gate = shown) => ({ id, ai, w, stratum: 's', shown, gate });
    const js = [j('a', 90, 10, 95), j('b', 40, 10, 90), j('c', 85, 100, 80), j('d', 85, 100, 60)];
    const p = proxyList(js, 70, 80, [10, 100]);
    expect(p.listed).toBe(120);
    expect(p.recall10).toBeCloseTo(10 / 210); // only a is within the first 10; d is under the gate
    expect(p.recall100).toBeCloseTo(110 / 210);
    expect(p.meanAi10).toBe(90);
  });
  it('splitStrata keeps strata apart and reweight restores their population', () => {
    const items = [...Array(10)].map((_, i) => ({ id: `a${i}`, stratum: 'a', w: 5 })).concat([{ id: 'b0', stratum: 'b', w: 1 }]);
    const { train, test } = splitStrata(items, 0.3, rng(1));
    expect(test.length).toBe(3);
    expect(train.length + test.length).toBe(11);
    expect(train.some((x) => x.id === 'b0')).toBe(true);
    expect(reweight(items, test).reduce((s, x) => s + x.w, 0)).toBeCloseTo(50);
  });
});

import { wNdcg } from '../scripts/calib-lib.ts';
describe('wNdcg', () => {
  it('is 1 when the order matches the AI and lower when reversed; ties do not depend on input order', () => {
    const mk = (ai: number[], shown: number[]) => ai.map((a, i) => ({ ai: a, w: 10, shown: shown[i] }));
    expect(wNdcg(mk([90, 80, 70, 40], [4, 3, 2, 1]))).toBeCloseTo(1);
    expect(wNdcg(mk([90, 80, 70, 40], [1, 2, 3, 4]))).toBeLessThan(0.8);
    expect(wNdcg(mk([90, 40], [5, 5]))).toBeCloseTo(wNdcg(mk([40, 90], [5, 5])));
  });
});
