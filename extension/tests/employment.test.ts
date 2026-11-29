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

test('lone Current role checkbox under a heading gets ticked', async () => {
  const { JSDOM } = await import('jsdom');
  const { collectQuestions } = await import('../src/lib/autofill/fields');
  const { fillQuestions } = await import('../src/lib/autofill/profile-fields');
  const dom = new JSDOM(`<div><h3>Company name</h3><input id="co"><div class="checkbox__wrapper"><div class="checkbox__input"><input aria-required="false" type="checkbox" id="current-role-0_1" name="current-role-0" value="1"></div><label for="current-role-0_1">Current role</label></div></div>`);
  const doc = dom.window.document;
  assert.equal(collectQuestions(doc).find((q) => q.kind === 'checkbox')?.label, 'Current role');
  const cur = { ...p, experiences: [{ ...p.experiences![0], current: true }] } as CandidateProfile;
  await fillQuestions(doc, cur, {});
  assert.equal((doc.getElementById('current-role-0_1') as HTMLInputElement).checked, true);
});

test('a disabled required field is not reported as empty', async () => {
  const { JSDOM } = await import('jsdom');
  const { buildFillReport } = await import('../src/lib/autofill/report');
  const w = new JSDOM(`<label for="a">End date year</label><input id="a" required disabled><label for="b">Name</label><input id="b" required>`).window;
  for (const k of ['HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLElement', 'HTMLButtonElement']) (globalThis as Record<string, unknown>)[k] = (w as unknown as Record<string, unknown>)[k];
  const doc = w.document;
  assert.deepEqual(buildFillReport(doc).empty, ['Name']);
});
