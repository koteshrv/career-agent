import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileLadder } from '../src/lib/profileFilters.ts';

const p = { role: 'Senior Software Engineer', country: 'IN', cities: ['Hyderabad'], skills: ['Azure API Management', 'Apigee Hybrid', 'Azure', 'Container Apps', 'Logic Apps'] };
test('skills become canonical, capped, and the first thing dropped', () => {
  const [full, noSkills, ...rest] = profileLadder(p);
  assert.equal(full.updates.skills, 'azure');
  assert.equal(full.updates.q, 'software engineer');
  assert.equal(full.updates.seniority, 'senior');
  assert.equal(noSkills.updates.skills, null);
  assert.equal(noSkills.updates.q, 'software engineer');
  assert.equal(rest.at(-1)!.updates.cities, null);
  assert.equal(rest.at(-1)!.updates.country, 'IN');
});
test('skills outside the index vocabulary are not used', () => {
  assert.equal(profileLadder(p, new Set(['java']))[0].updates.skills, null);
  assert.equal(profileLadder({ role: 'Java developer', skills: ['Java'] })[0].updates.skills, 'java');
});
