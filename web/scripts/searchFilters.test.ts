import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chipsFromParams, removeChip } from '../src/lib/searchFilters.ts';
import { appliedFilters } from '../src/lib/appliedFilters.ts';

test('chipsFromParams returns one chip per seniority value with human labels', () => {
  const sp = new URLSearchParams('seniority=mid,senior');
  const chips = chipsFromParams(sp);
  assert.deepEqual(chips, [
    { keys: 'seniority:mid', label: 'Mid' },
    { keys: 'seniority:senior', label: 'Senior' },
  ]);
});

test('chipsFromParams returns one chip per job category with human labels', () => {
  const sp = new URLSearchParams('job_category=software_engineering,data_ai');
  const chips = chipsFromParams(sp);
  assert.deepEqual(chips, [
    { keys: 'job_category:software_engineering', label: 'Software engineering' },
    { keys: 'job_category:data_ai', label: 'Data / AI' },
  ]);
});

test('single seniority and category values keep working for old links and saved searches', () => {
  const sp = new URLSearchParams('seniority=lead&job_category=design');
  const chips = chipsFromParams(sp);
  assert.deepEqual(chips, [
    { keys: 'seniority:lead', label: 'Lead' },
    { keys: 'job_category:design', label: 'Design' },
  ]);
});

test('unknown seniority or category values fall back to their raw string', () => {
  const sp = new URLSearchParams('seniority=staff&job_category=robotics');
  const chips = chipsFromParams(sp);
  assert.deepEqual(chips, [
    { keys: 'seniority:staff', label: 'staff' },
    { keys: 'job_category:robotics', label: 'robotics' },
  ]);
});

test('removeChip removes one value from comma-separated list and deletes param when empty', () => {
  let sp = new URLSearchParams('seniority=mid,senior&job_category=software_engineering,data_ai');

  // Remove one seniority
  sp = removeChip(sp, 'seniority:mid');
  assert.equal(sp.get('seniority'), 'senior');
  assert.equal(sp.get('job_category'), 'software_engineering,data_ai');

  // Remove last seniority -> param deleted
  sp = removeChip(sp, 'seniority:senior');
  assert.equal(sp.has('seniority'), false);

  // Remove one category
  sp = removeChip(sp, 'job_category:data_ai');
  assert.equal(sp.get('job_category'), 'software_engineering');

  // Remove last category -> param deleted
  sp = removeChip(sp, 'job_category:software_engineering');
  assert.equal(sp.has('job_category'), false);
});

test('removeChip and chipsFromParams tolerate spaces around commas', () => {
  let sp = new URLSearchParams('seniority=mid, senior');
  assert.deepEqual(chipsFromParams(sp).map((c) => c.label), ['Mid', 'Senior']);

  sp = removeChip(sp, 'seniority:mid');
  assert.equal(sp.get('seniority'), 'senior');
});

test('removeChip drops whole param when called without colon', () => {
  const sp = new URLSearchParams('seniority=mid,senior&job_category=design');
  const next = removeChip(sp, 'seniority');
  assert.equal(next.has('seniority'), false);
  assert.equal(next.get('job_category'), 'design');
});

test('appliedFilters integrates with multi-value seniority and category chips', () => {
  const sp = new URLSearchParams('seniority=intern,lead&job_category=product');
  const applied = appliedFilters(sp);
  assert.deepEqual(applied.map((a) => a.id), ['seniority:intern', 'seniority:lead', 'job_category:product']);
  assert.deepEqual(applied.map((a) => a.label), ['Intern', 'Lead', 'Product']);

  const withoutIntern = applied[0].without(sp);
  assert.equal(withoutIntern.get('seniority'), 'lead');
  assert.equal(withoutIntern.get('job_category'), 'product');
});

test('chipsFromParams returns one chip per sector value with human labels', () => {
  const sp = new URLSearchParams('sector=government,banking');
  const chips = chipsFromParams(sp);
  assert.deepEqual(chips, [
    { keys: 'sector:government', label: 'Government' },
    { keys: 'sector:banking', label: 'Banking' },
  ]);
});

test('unknown sector values format cleanly', () => {
  const sp = new URLSearchParams('sector=defense_aerospace');
  const chips = chipsFromParams(sp);
  assert.deepEqual(chips, [
    { keys: 'sector:defense_aerospace', label: 'Defense aerospace' },
  ]);
});

test('removeChip removes one sector and deletes param when empty', () => {
  let sp = new URLSearchParams('sector=government,banking');
  sp = removeChip(sp, 'sector:government');
  assert.equal(sp.get('sector'), 'banking');

  sp = removeChip(sp, 'sector:banking');
  assert.equal(sp.has('sector'), false);
});

test('appliedFilters integrates with multi-value sector chips', () => {
  const sp = new URLSearchParams('sector=government,banking');
  const applied = appliedFilters(sp);
  assert.deepEqual(applied.map((a) => a.id), ['sector:government', 'sector:banking']);
  assert.deepEqual(applied.map((a) => a.label), ['Government', 'Banking']);

  const withoutGov = applied[0].without(sp);
  assert.equal(withoutGov.get('sector'), 'banking');
});

