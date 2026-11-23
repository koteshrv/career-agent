import test from 'node:test';
import assert from 'node:assert/strict';
import { isSampleResume } from '../src/lib/sampleResume.ts';
import { totalYears, yearsFromExperience } from '../src/lib/onboarding.ts';

test('template sample text and template file names are flagged, real resumes are not', () => {
  assert.equal(isSampleResume('% Content below is SAMPLE TEXT: replace every line with your own.'), true);
  assert.equal(isSampleResume('', 'plain-template.tex'), true);
  assert.equal(isSampleResume('Jane Doe, Staff Engineer', 'jane.pdf'), false);
  assert.equal(isSampleResume(null, undefined), false);
});

test('total years: the entered value wins; derived years are one half-year-rounded value', () => {
  const now = new Date('2026-11-23');
  const experiences = [{ startDate: '2019-05-01' }] as never;
  assert.equal(yearsFromExperience({ experiences }, now), 7.5);
  assert.equal(totalYears({ totalExperienceYears: 6, experiences }), 6);
  assert.equal(totalYears({ totalExperienceYears: null, experiences }), yearsFromExperience({ experiences }));
});
