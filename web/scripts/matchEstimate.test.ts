import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchLabel, matchLevel, skillsLine } from '../src/lib/matchEstimate.ts';

test('matchLabel', () => {
  assert.equal(matchLabel(72), 'Match 72%');
  assert.equal(matchLabel(71.6, true), 'Estimated match 72%');
  assert.equal(matchLabel(140), 'Match 100%');
});
test('matchLevel thresholds', () => {
  assert.deepEqual([70, 69, 50, 49].map(matchLevel), ['strong', 'fair', 'fair', 'weak']);
});
test('skillsLine', () => {
  assert.equal(skillsLine(5, 12), '5 of 12 skills');
  assert.equal(skillsLine(null, 0), null);
  assert.equal(skillsLine(0, 3), '0 of 3 skills');
});
