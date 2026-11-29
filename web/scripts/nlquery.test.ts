import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuery, detectBox, detectSearchHints } from '../src/lib/nlquery.ts';
import { chipsFromParams, dropParams, filtersToParams } from '../src/lib/searchFilters.ts';

test('a sentence becomes chips and leftover text', () => {
  const r = parseQuery('java backend bangalore 3-5 yrs 20 lpa remote ok');
  assert.deepEqual(r.filters.cities, ['Bengaluru']);
  assert.equal(r.filters.yoe_min, 3);
  assert.equal(r.filters.salary_lpa_min, 20);
  assert.ok(r.explain.length >= 4);
});

test('filters round-trip through the URL and back to removable chips', () => {
  const f = parseQuery('react developer pune 2-4 years notice 30 days').filters;
  const p = filtersToParams(f);
  assert.equal(p.cities, 'Pune');
  assert.equal(p.notice_max_days, '30');
  const chips = chipsFromParams(new URLSearchParams(p));
  assert.ok(chips.some((c) => c.label === 'Pune') && chips.some((c) => c.label.includes('30 days')));
  const next = dropParams(new URLSearchParams(p), 'yoe_min,yoe_max');
  assert.equal(next.get('yoe_min'), null);
});

test('"20+ lpa" (plus before the unit) is a salary floor', () => {
  for (const q of ['senior react developer in pune, 20+ lpa, remote', 'backend 20+ LPA', 'java 20 lpa+']) assert.equal(parseQuery(q).filters.salary_lpa_min, 20, q);
  assert.equal(parseQuery('react developer 20+ lpa').text, 'developer');
});

test('detectSearchHints offers optional suggestions for city, remote, experience without auto-applying', () => {
  const hints = detectSearchHints('azure apim pune 3 years remote');
  assert.equal(hints.length, 3);
  assert.equal(hints.some((h) => h.label === 'Apply filter: Pune'), true);
  assert.equal(hints.some((h) => h.label === 'Apply filter: Remote'), true);
  assert.equal(hints.some((h) => h.label === 'Apply filter: 3 yrs'), true);

  // Plain query without structured terms has no suggestions
  assert.deepEqual(detectSearchHints('azure apim'), []);
  assert.deepEqual(detectSearchHints('"azure apim" -contract'), []);
});

test('detectSearchHints omits hints already applied in search params', () => {
  const sp = new URLSearchParams('cities=Pune&workplace_type=remote');
  const hints = detectSearchHints('azure apim pune remote 3-5 yrs', sp);
  // Pune and remote are already applied, only experience should be suggested
  assert.equal(hints.length, 1);
  assert.equal(hints[0].label, 'Apply filter: 3–5 yrs');
  assert.equal(hints[0].cleanQ, 'azure apim pune remote');
});

test('legacy detectBox helper extracts filters for backwards compatibility', () => {
  const r = detectBox('azure apim pune 3 years remote');
  assert.deepEqual(r.filters.cities, ['Pune']);
  assert.equal(r.filters.yoe_min, 3);
  assert.equal(r.filters.workplace, 'remote');
  assert.equal(r.text, 'azure apim');
});
