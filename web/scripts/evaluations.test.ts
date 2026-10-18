import { test } from 'node:test';
import assert from 'node:assert/strict';
import { excludedTerm, score100, serverEvaluation, verdictFor } from '../src/lib/evaluations.ts';

test('excluded postings name the term, in both backend formats', () => {
  assert.equal(excludedTerm({ match_reason: 'Excluded: intern' }), 'intern');
  assert.equal(excludedTerm({ match_reason: "Excluded by JD content filter (dealbreaker 'sales' found in job description)." }), 'sales');
  assert.equal(excludedTerm({ match_reason: 'Excluded by content filter (dealbreaker or non-target keyword in job description).' }), '');
  assert.equal(excludedTerm({ match_reason: 'Strong match on Go and Kafka' }), null);
  assert.equal(excludedTerm({}), null);
});

test('one 0-100 scale: local scores round-trip, verdicts follow one rule', () => {
  const e = serverEvaluation({ id: '7', match_score: 83, match_reason: 'Good fit' })!;
  assert.equal(score100(e), 83);
  assert.equal(e.verdict, 'PASS');
  assert.equal(verdictFor(60), 'MARGINAL');
  assert.equal(verdictFor(40), 'FAIL');
  assert.equal(serverEvaluation({ id: '8', match_score: null }), undefined);
});
