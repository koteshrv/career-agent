import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appliedFilters } from '../src/lib/appliedFilters.ts';

const IN = { country: 'IN', name: 'India', source: 'ip' as const };

test('a detected country counts, is labelled, and removing it means Anywhere', () => {
  const f = appliedFilters(new URLSearchParams('workplace_type=remote&skills=react,go'), IN);
  assert.deepEqual(f.map((x) => x.id), ['country', 'workplace_type', 'skills:react', 'skills:go']);
  assert.equal(f[0].source, 'location');
  assert.equal(f[0].without(new URLSearchParams()).get('anywhere'), '1');
});

test('an explicit country wins, Anywhere hides the detected one, a profile country says so', () => {
  assert.equal(appliedFilters(new URLSearchParams('country=US'), IN)[0].source, 'search');
  assert.deepEqual(appliedFilters(new URLSearchParams('anywhere=1'), IN).map((x) => x.id), ['anywhere']);
  assert.equal(appliedFilters(new URLSearchParams(), { ...IN, source: 'profile' })[0].source, 'profile');
  assert.equal(appliedFilters(new URLSearchParams()).length, 0);
});
