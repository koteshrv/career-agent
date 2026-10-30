import { test } from 'node:test';
import assert from 'node:assert/strict';
import { facetParams, jobsLink, toggleFilter } from '../src/lib/stats.ts';

test('toggleFilter adds and removes a value, keeping others', () => {
  let sp = toggleFilter(new URLSearchParams(), 'city', 'Pune');
  sp = toggleFilter(sp, 'city', 'Delhi');
  sp = toggleFilter(sp, 'skill', 'go');
  assert.deepEqual(sp.getAll('city'), ['Pune', 'Delhi']);
  sp = toggleFilter(sp, 'city', 'Pune');
  assert.equal(sp.toString(), 'skill=go&city=Delhi');
});

test('facetParams drops unknown params and sorts', () => {
  assert.equal(facetParams(new URLSearchParams('x=1&city=b&city=a&skill=')).toString(), 'city=a&city=b');
});

test('jobsLink maps explorer filters to /jobs params', () => {
  assert.equal(jobsLink(new URLSearchParams()), '/jobs');
  const l = jobsLink(new URLSearchParams('city=Pune&city=Delhi&skill=go&category=backend&work_mode=remote'));
  assert.equal(decodeURIComponent(l), '/jobs?cities=Pune,Delhi&skills=go&job_category=backend&workplace_type=remote');
});
