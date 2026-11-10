import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuery, detectBox } from '../src/lib/nlquery.ts';
import { chipsFromParams, dropParams, filtersToParams, passes } from '../src/lib/searchFilters.ts';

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

test('client filter keeps jobs whose data is missing and drops the ones that contradict', () => {
  const f = new URLSearchParams({ yoe_min: '3', yoe_max: '5', salary_lpa_min: '20', cities: 'Pune' });
  const j = (o: object) => ({ id: '1', company: 'A', title: 'T', url: 'u', created_at: '', location: 'Pune', ...o }) as never;
  assert.equal(passes(j({}), f), true);
  assert.equal(passes(j({ structured_metadata: { yoe_min: 8, yoe_max: 12 } }), f), false);
  assert.equal(passes(j({ structured_metadata: { yoe_min: 4, yoe_max: 6 } }), f), true);
  assert.equal(passes(j({ location: 'Chennai' }), f), false);
  assert.equal(passes(j({ country_code: 'IN', structured_metadata: { salary_min: 1000000, currency: 'INR', salary_period: 'year' } }), f), false);
});

test('"20+ lpa" (plus before the unit) is a salary floor', () => {
  for (const q of ['senior react developer in pune, 20+ lpa, remote', 'backend 20+ LPA', 'java 20 lpa+']) assert.equal(parseQuery(q).filters.salary_lpa_min, 20, q);
  assert.equal(parseQuery('react developer 20+ lpa').text, 'developer');
});

test('the search box takes out only a place, experience and remote; every other word stays text', () => {
  const r = detectBox('azure apim pune 3 years remote');
  assert.deepEqual(r.filters.cities, ['Pune']);
  assert.equal(r.filters.yoe_min, 3);
  assert.equal(r.filters.workplace, 'remote');
  assert.equal(r.text, 'azure apim');
  for (const q of ['senior react developer', 'react 20 lpa', 'azure apim']) {
    const d = detectBox(q);
    assert.deepEqual(d.filters, {}, q);
    assert.equal(d.text, q);
  }
});
