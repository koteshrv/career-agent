import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OVERVIEW_KEY, parseOverview, readOverview, saveOverview } from '../src/lib/overviewCache.ts';

test('parseOverview accepts a real snapshot and rejects anything else', () => {
  assert.equal(parseOverview(JSON.stringify({ jobs: 5, companies: 2 }))?.jobs, 5);
  for (const bad of [null, '', 'x', '{}', JSON.stringify({ jobs: 0, companies: 1 }), JSON.stringify({ jobs: '5', companies: 1 })]) assert.equal(parseOverview(bad), undefined);
});

test('the cache round-trips and survives a broken store', () => {
  const mem: Record<string, string> = {};
  const store = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; } };
  assert.equal(readOverview(store), undefined);
  saveOverview({ jobs: 9, companies: 3 } as never, store);
  assert.ok(mem[OVERVIEW_KEY]);
  assert.equal(readOverview(store)?.companies, 3);
  assert.equal(readOverview({ getItem: () => { throw new Error('denied'); } }), undefined);
});
