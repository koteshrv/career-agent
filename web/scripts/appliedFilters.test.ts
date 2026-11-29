import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appliedFilters, emptyRelaxations, pendingChanges } from '../src/lib/appliedFilters.ts';

const IN = { country: 'IN', name: 'India', source: 'ip' as const };

test('a default country is one short removable pill; removing it means Anywhere', () => {
  const f = appliedFilters(new URLSearchParams('workplace_type=remote&must_skills=react,go'), IN);
  assert.deepEqual(f.map((x) => x.id), ['country', 'workplace_type', 'must_skills:react', 'must_skills:go']);
  assert.deepEqual(f.map((x) => x.label), ['India', 'Remote', 'Must have react', 'Must have go']);
  assert.equal(f[0].without(new URLSearchParams()).get('anywhere'), '1');
  assert.equal(f[2].without(new URLSearchParams('must_skills=react,go')).get('must_skills'), 'go');
});

test('no label carries where it came from', () => {
  const f = appliedFilters(new URLSearchParams('country=US&cities=Pune&yoe_min=3&yoe_max=5&date=week'), IN, { blockedCompanies: ['Acme'] });
  for (const x of f) assert.doesNotMatch(x.label, /from your|detected|Location:/i);
  assert.equal('source' in f[0], false);
});

test('an explicit country wins, Anywhere hides the default one', () => {
  assert.equal(appliedFilters(new URLSearchParams('country=US'), IN)[0].label, 'United States');
  assert.deepEqual(appliedFilters(new URLSearchParams('anywhere=1'), IN).map((x) => x.id), ['anywhere']);
  assert.equal(appliedFilters(new URLSearchParams()).length, 0);
});

test('typed words are not filters: q and unknown skills add no pill', () => {
  assert.equal(appliedFilters(new URLSearchParams('q=azure apim&skills=azure')).length, 0);
});

test('one number of years reads "3 yrs", a range "3–5 yrs"', () => {
  assert.equal(appliedFilters(new URLSearchParams('yoe_min=3&yoe_max=3'))[0].label, '3 yrs');
  assert.equal(appliedFilters(new URLSearchParams('yoe_min=3&yoe_max=5'))[0].label, '3–5 yrs');
});

test('pending changes: keys that differ from the page, the open posting ignored', () => {
  const page = new URLSearchParams('q=react&job=1');
  assert.equal(pendingChanges(new URLSearchParams('q=react'), page), 0);
  assert.equal(pendingChanges(new URLSearchParams('q=react&view=all&cities=Pune'), page), 2);
  assert.equal(pendingChanges(new URLSearchParams(), page), 1);
});

test('empty result offers to drop the cities (else the country) and the keyword', () => {
  const sp = new URLSearchParams('q=azure apim&cities=Hyderabad&country=IN');
  const r = emptyRelaxations(sp);
  assert.deepEqual(r.map((x) => x.label), ['Remove Hyderabad', 'Remove "azure apim"']);
  assert.equal(r[0].without(sp).has('cities'), false);
  assert.deepEqual(emptyRelaxations(new URLSearchParams('country=US')).map((x) => x.label), ['Remove United States']);
  assert.equal(emptyRelaxations(new URLSearchParams()).length, 0);
});
