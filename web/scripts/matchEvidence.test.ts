import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atsLine, evidenceTotals, groupWarnings, sortEvidence } from '../src/lib/matchEvidence.ts';

const row = (requirement: string, importance: 'must' | 'nice', status: 'met' | 'partial' | 'missing') => ({ requirement, importance, status, evidence: '', verified: status !== 'missing' });

test('evidenceTotals counts statuses and missing must-haves', () => {
  const t = evidenceTotals([row('a', 'must', 'met'), row('b', 'must', 'missing'), row('c', 'nice', 'missing'), row('d', 'nice', 'partial')]);
  assert.deepEqual(t, { met: 1, partial: 1, missing: 2, mustMissing: 1 });
});

test('sortEvidence puts missing must-haves first, keeps the API order within a group', () => {
  const out = sortEvidence([row('nice-met', 'nice', 'met'), row('must-met', 'must', 'met'), row('must-miss', 'must', 'missing'), row('must-part', 'must', 'partial'), row('nice-miss', 'nice', 'missing')]);
  assert.deepEqual(out.map((r) => r.requirement), ['must-miss', 'must-part', 'must-met', 'nice-miss', 'nice-met']);
});

test('atsLine handles a null score', () => {
  assert.match(atsLine(null), /too few/);
  assert.equal(atsLine(60), '60% of the skills this posting names are on your resume.');
});

test('groupWarnings groups by place and deduplicates claims', () => {
  const w = (where: string, claim: string) => ({ where, claim, kind: 'term' as const, reason: '' });
  assert.deepEqual(groupWarnings([w('Acme', 'kafka'), w('Summary', 'stripe'), w('Acme', 'kafka'), w('Acme', '65')]), [
    { where: 'Acme', claims: ['kafka', '65'] }, { where: 'Summary', claims: ['stripe'] },
  ]);
  assert.deepEqual(groupWarnings(undefined), []);
});
