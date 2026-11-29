import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelOf, matchWord, scoreReason, ESTIMATED_TITLE, hasSkill, candidateParams } from '../src/lib/matchEstimate.ts';

test('label mapping, word and one-line reason', () => {
  assert.deepEqual([75, 55, 35, 34].map((n) => labelOf(n)), ['strong', 'good', 'fair', 'low']);
  assert.equal(matchWord(90), 'Strong match');
  assert.equal(matchWord(20, 'fair'), 'Fair match');
  assert.match(ESTIMATED_TITLE, /not read by AI/);
  assert.equal(scoreReason('Strong fit on Python. Missing Go.', { skills_have: ['x'] }), 'Strong fit on Python.');
  assert.equal(scoreReason('No full stop here'), 'No full stop here');
  assert.equal(scoreReason(undefined, { skills_have: ['a', 'b', 'c', 'd'] }), 'Matches a, b, c, d');
  assert.equal(scoreReason('', {}), null);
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
