import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateText, labelOf, mutedEstimateText, ESTIMATED_MATCH_LABEL, ESTIMATED_TITLE, haveLine, missingLine, rowSkills, hasSkill, candidateParams } from '../src/lib/matchEstimate.ts';

test('label mapping and text', () => {
  assert.equal(estimateText({ match: 68, match_label: 'good' }), 'Estimated match · 68');
  assert.equal(estimateText({ match: 90, match_label: 'strong' }), 'Estimated match · 90');
  assert.equal(estimateText({ match: 20.4, match_label: 'low' }), 'Estimated match · 20');
  assert.equal(estimateText({ match: 140 }), 'Estimated match · 100');
  assert.equal(estimateText({}), null);
  assert.equal(mutedEstimateText({ match: 74 }), 'est. 74');
  assert.equal(mutedEstimateText(undefined), null);
  assert.equal(ESTIMATED_MATCH_LABEL, 'Estimated match');
  assert.match(ESTIMATED_TITLE, /skills, target roles and experience/);
  assert.match(ESTIMATED_TITLE, /not read by AI/);
  assert.deepEqual([75, 55, 35, 34].map((n) => labelOf(n)), ['strong', 'good', 'fair', 'low']);
});
test('have and missing lines', () => {
  assert.equal(haveLine(['Python', 'FastAPI', 'GCP']), 'You have: Python, FastAPI, GCP');
  assert.equal(haveLine([]), null);
  assert.equal(missingLine(undefined), null);
  assert.equal(rowSkills({ skills_have: ['a', 'b', 'c', 'd'], skills_missing: ['x', 'y', 'z'] }), 'You have: a, b, c · Missing: x, y');
  assert.equal(rowSkills({ skills_have: ['a'], skills_missing: [] }), 'You have: a');
  assert.equal(rowSkills({}), null);
  assert.ok(hasSkill(['Python'], ' python '));
  assert.ok(!hasSkill(undefined, 'Go'));
});
test('filters map to candidate params', () => {
  assert.equal(candidateParams({}, 50, 0), 'limit=50&offset=0');
  assert.equal(
    candidateParams({ q: 'python, go', company: 'Acme', country: 'IN', workplace: 'remote', date: 'week' }, 50, 100),
    'limit=50&offset=100&q=python%2C+go&company=Acme&country=IN&workplace_type=remote&posted_within_days=7'
  );
  assert.match(candidateParams({ date: '24h' }, 50, 0), /posted_within_days=1$/);
  assert.match(candidateParams({ date: 'month' }, 50, 0), /posted_within_days=30$/);
  assert.equal(candidateParams({ date: 'bogus' }, 50, 0), 'limit=50&offset=0');
});
