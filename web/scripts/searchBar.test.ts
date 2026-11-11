import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cityOptions, countryOptions, fitChips, locationLabel } from '../src/lib/searchBar.ts';

const chips = ['Pune', 'Remote', '3-5 yrs', 'Senior'].map((label) => ({ label }));

test('fitChips shows what fits and counts the rest', () => {
  assert.deepEqual(fitChips(chips, 1000), { shown: chips, hidden: 0 });
  const r = fitChips(chips, 22);
  assert.equal(r.shown.length + r.hidden, 4);
  assert.ok(r.hidden > 0);
});
test('fitChips always shows one chip', () => {
  assert.equal(fitChips(chips, 0).shown.length, 1);
  assert.equal(fitChips(chips, 0).hidden, 3);
  assert.deepEqual(fitChips([], 10), { shown: [], hidden: 0 });
});

test('cityOptions keeps the API order and the chosen cities', () => {
  const f = [{ key: 'London', count: 9 }, { key: 'Leeds', count: 3 }, { key: 'Bath', count: 1 }];
  assert.deepEqual(cityOptions(f, [], 2).map((c) => c.key), ['London', 'Leeds']);
  assert.deepEqual(cityOptions(f, ['leeds', 'Cardiff'], 2).map((c) => c.key), ['London', 'Leeds', 'Cardiff']);
  assert.deepEqual(cityOptions(undefined), []);
});

test('countryOptions sorts by job count and drops non-codes', () => {
  const r = countryOptions([{ key: 'GB', count: 5 }, { key: 'US', count: 50 }, { key: 'xx_other', count: 99 }], (c) => c.toLowerCase());
  assert.deepEqual(r.map((c) => c.code), ['US', 'GB']);
  assert.equal(r[0].name, 'us');
});

test('locationLabel', () => {
  const n = (c: string) => (c === 'IN' ? 'India' : c);
  assert.equal(locationLabel([], '', n), 'Anywhere');
  assert.equal(locationLabel([], 'IN', n), 'India');
  assert.equal(locationLabel(['Pune'], 'IN', n), 'Pune');
  assert.equal(locationLabel(['Pune', 'Delhi', 'Goa'], 'IN', n), 'Pune +2');
});
