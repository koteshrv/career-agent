import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileLadder } from '../src/lib/profileFilters.ts';

const p = { role: 'Senior Software Engineer', country: 'IN', cities: ['Hyderabad'], workMode: 'remote' };
test('Apply my profile sets title words, place, seniority and work mode, and never skills', () => {
  const [full, relaxed, ...rest] = profileLadder(p);
  assert.equal(full.updates.q, 'software engineer');
  assert.equal(full.updates.seniority, 'senior');
  assert.equal(full.updates.workplace_type, 'remote');
  for (const r of [full, relaxed, ...rest]) { assert.equal('skills' in r.updates, false); assert.equal('must_skills' in r.updates, false); }
  assert.equal(relaxed.updates.seniority, null);
  assert.equal(rest.at(-1)!.updates.cities, null);
  assert.equal(rest.at(-1)!.updates.country, 'IN');
});
