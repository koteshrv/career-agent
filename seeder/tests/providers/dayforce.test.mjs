import test from 'node:test';
import assert from 'node:assert/strict';
import dayforce, { parseDayforceJobs, resolveDayforceBoard, assertDayforceUrl, formatLocations } from '../../sources/providers/dayforce.mjs';

const posting = (id, over = {}) => ({
  jobPostingId: id,
  jobTitle: `Role ${id}`,
  jobDescription: '<p>Great job &amp; perks</p>',
  postingStartTimestampUTC: '2026-03-01T10:00:00Z',
  hasVirtualLocation: false,
  postingLocations: [{ cityName: 'Dallas', stateCode: 'TX', isoCountryCode: 'US' }],
  ...over,
});

test('id and resolveDayforceBoard / detect', () => {
  assert.equal(dayforce.id, 'dayforce');
  const d = dayforce.detect({ careers_url: 'https://jobs.dayforcehcm.com/en-US/acme/portal' });
  assert.deepEqual(d, { url: 'https://jobs.dayforcehcm.com/en-US/acme/portal' });

  assert.deepEqual(resolveDayforceBoard({ board: 'acme/portal' }), { tenant: 'acme', site: 'portal', culture: 'en-US' });
  assert.deepEqual(resolveDayforceBoard({ board: 'acme/portal/en-GB' }), { tenant: 'acme', site: 'portal', culture: 'en-GB' });
  assert.deepEqual(resolveDayforceBoard({ careers_url: 'https://jobs.dayforcehcm.com/en-US/acme/portal/jobs/123' }), { tenant: 'acme', site: 'portal', culture: 'en-US' });
  assert.equal(resolveDayforceBoard({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertDayforceUrl guards allowed host', () => {
  assert.equal(assertDayforceUrl('https://jobs.dayforcehcm.com/api/auth/csrf'), 'https://jobs.dayforcehcm.com/api/auth/csrf');
  assert.throws(() => assertDayforceUrl('http://jobs.dayforcehcm.com/'), /forbidden url protocol/);
  assert.throws(() => assertDayforceUrl('https://evil.com/'), /forbidden url host/);
});

test('formatLocations handles virtual and physical locations', () => {
  assert.equal(formatLocations([{ cityName: 'New York', stateCode: 'NY', isoCountryCode: 'US' }], false), 'New York, NY, US');
  assert.equal(formatLocations([], true), 'Remote');
  assert.equal(formatLocations([], false), '');
});

test('parseDayforceJobs normalizes postings', () => {
  const list = [
    posting(10),
    posting(10), // dupe
    posting(0),  // invalid
    posting(11, { jobTitle: '' }), // empty title
    posting(12, { hasVirtualLocation: true, postingLocations: [] }),
  ];
  const jobs = parseDayforceJobs(list, 'Acme', { tenant: 'acme', site: 'portal', culture: 'en-US' });
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Role 10',
    url: 'https://jobs.dayforcehcm.com/en-US/acme/portal/jobs/10',
    company: 'Acme',
    location: 'Dallas, TX, US',
    postedAt: Date.parse('2026-03-01T10:00:00Z'),
    description: 'Great job & perks',
  });
  assert.equal(jobs[1].location, 'Remote');
});
