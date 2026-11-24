import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalKey } from '../src/lib/autofill/canonical';
import { profileAnswer, parseYearMonth } from '../src/lib/autofill/profile-fields';
import type { CandidateProfile } from '../src/types';

const p = { firstName: 'A', lastName: 'B', email: '', phone: '', location: '', linkedinUrl: '', githubUrl: '', portfolioUrl: '', workAuthorization: '', requiresSponsorship: false,
  experiences: [{ id: '1', company: 'Acme', role: 'Senior Frontend Engineer', startDate: '2022-03', endDate: '', current: false, description: '' }] } as CandidateProfile;

test('employment date labels are job dates, not the availability date', () => {
  assert.equal(canonicalKey('Start date month'), 'jobStartMonth');
  assert.equal(canonicalKey('Start date year'), 'jobStartYear');
  assert.equal(canonicalKey('End date month'), 'jobEndMonth');
  assert.equal(canonicalKey('End date year'), 'jobEndYear');
  assert.equal(canonicalKey('Earliest start date'), 'availableFrom');
});
test('dates come from the latest job, and an open-ended job has no end', () => {
  assert.equal(profileAnswer('jobStartYear', 'Start date year', p)?.text, '2022');
  assert.equal(profileAnswer('jobStartMonth', 'Start date month', p)?.text, 'March');
  assert.equal(profileAnswer('jobEndYear', 'End date year', p), null);
  assert.equal(profileAnswer('currentTitle', 'Current Designation', p)?.text, 'Senior Frontend Engineer');
  assert.deepEqual(parseYearMonth('Mar 2022'), { year: 2022, month: 3 });
  assert.deepEqual(parseYearMonth('03/2022'), { year: 2022, month: 3 });
  assert.deepEqual(parseYearMonth('2022'), { year: 2022, month: undefined });
});

test('Current role checkbox is ticked for a current job', () => {
  assert.equal(canonicalKey('Current role'), 'jobCurrent');
  assert.equal(profileAnswer('jobCurrent', 'Current role', p, {}, 'checkbox')?.text, 'Current role');
});

test('Current Designation can fall back to a career stage', () => {
  assert.ok(profileAnswer('currentTitle', 'Current Designation', p)?.alts?.includes('Experienced Professional'));
});
