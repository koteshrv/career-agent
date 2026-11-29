// npm test (Node 23.6+ runs TypeScript directly)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answersFor } from '../src/lib/answers.ts';
import { DEFAULT_PROFILE } from '../src/types/profile.ts';

test('copy-ready answers: one LPA number to paste, only what is filled in', () => {
  const p = { ...DEFAULT_PROFILE, firstName: 'Asha', lastName: 'Rao', email: 'asha@example.com', currentCtcFixedLpa: 12, currentCtcVariableLpa: 2.5, expectedCtcLpa: 20, noticePeriodDays: 0, workAuthorization: 'INDIAN_CITIZEN' as const };
  const { answers, missing } = answersFor(p, 'Dear team,\nHello.');
  const by = Object.fromEntries(answers.map((a) => [a.label, a]));
  assert.equal(by['Full name'].copy, 'Asha Rao');
  assert.equal(by['Current CTC (LPA)'].copy, '14.5');
  assert.equal(by['Current CTC (LPA)'].shown, '14.5 LPA (12 fixed + 2.5 variable)');
  assert.equal(by['Expected CTC (LPA)'].copy, '20');
  assert.equal(by['Notice period'].copy, 'Immediate joiner');
  assert.equal(by['Work authorization'].copy, 'Indian citizen');
  assert.equal(by['Cover letter'].copy, 'Dear team,\nHello.');
  assert.deepEqual(missing, ['Phone', 'LinkedIn']);
  assert.equal(answersFor(DEFAULT_PROFILE).answers.length, 0);
});
