import test from 'node:test';
import assert from 'node:assert/strict';
import { packFacets } from '../../sources/providers/workday.mjs';

const loc = (counts) => ({ dim: 'locations', exclusive: false, values: counts.map((count, i) => ({ id: `l${i}`, count })) });

test('packFacets groups a many-valued location facet under the cap', () => {
  const [f] = packFacets([loc(Array.from({ length: 3000 }, (_, i) => (i % 3) + 1))], 2000);
  assert.ok(f.values.length <= 30);
  assert.ok(f.values.every((v) => v.count < 2000));
  const ids = f.values.flatMap((v) => v.id.split('|'));
  assert.equal(ids.length, 3000);
  assert.equal(new Set(ids).size, 3000);
});

test('packFacets keeps a value at or over the cap alone', () => {
  const [f] = packFacets([loc([2500, ...Array(30).fill(5)])], 2000);
  assert.ok(f.values.some((v) => v.id === 'l0' && v.count === 2500));
  assert.equal(f.values.length, 2);
});

test('packFacets leaves exclusive, small and count-less facets alone', () => {
  const ex = { ...loc(Array(50).fill(1)), exclusive: true };
  const small = loc([1, 2, 3]);
  const unk = { dim: 'locations', exclusive: false, values: Array.from({ length: 50 }, (_, i) => ({ id: `u${i}` })) };
  assert.deepEqual(packFacets([ex, small, unk], 2000), [ex, small, unk]);
});

test('packFacets never puts more than 100 ids in one group', () => {
  const [f] = packFacets([loc(Array(1000).fill(1))], 2000);
  assert.ok(f.values.every((v) => v.id.split('|').length <= 100));
  assert.equal(f.values.length, 10);
});
