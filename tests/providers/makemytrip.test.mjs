import test from 'node:test';
import assert from 'node:assert/strict';
import makemytrip, { parseMakeMyTripJobs } from '../../sources/providers/makemytrip.mjs';

const row = (id, over = {}) => ({
  job_id: id,
  job_title: `Product Manager ${id}`,
  location: ['Pune, Maharashtra, India (Pune_HQ)'],
  location_country: 'India',
  post_on_careers_page: 1,
  job_created_timestamp: '05-08-2026 14:39:57',
  ...over,
});

test('id and explicit-only detect', () => {
  assert.equal(makemytrip.id, 'makemytrip');
  assert.ok(makemytrip.detect({ provider: 'makemytrip' })?.url);
  assert.equal(makemytrip.detect({ careers_url: 'https://careers.makemytrip.com/prod/jobs' }), null);
  assert.equal(makemytrip.detect(null), null);
});

test('normalizes a row: URL from id + slug, IST timestamp', () => {
  const jobs = parseMakeMyTripJobs({ allJobs: [row('a1', { job_title: 'Finance & Accounts - Lead' })] }, 'Acme');
  assert.deepEqual(jobs, [{
    title: 'Finance & Accounts - Lead',
    url: 'https://careers.makemytrip.com/prod/opportunity/a1/finance-%26-accounts---lead',
    company: 'Acme',
    location: 'Pune, Maharashtra, India (Pune_HQ)',
    postedAt: Date.parse('2026-08-05T14:39:57+05:30'),
  }]);
});

test('keeps only rows the public careers page shows; drops bad rows and duplicates', () => {
  const jobs = parseMakeMyTripJobs({ allJobs: [
    row('a1'),
    row('a1'),
    row('a2', { post_on_careers_page: 0, post_on_ijp_page: 1 }),
    row('a3', { job_title: ' ' }),
    row('', {}),
    row('\uD800'),
    null,
    row('a4', { job_created_timestamp: 'garbage', location: undefined }),
  ] }, 'Acme');
  assert.deepEqual(jobs.map(j => j.url.split('/').at(-2)), ['a1', 'a4']);
  assert.equal(jobs[1].postedAt, undefined);
  assert.equal(jobs[1].location, 'India');
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseMakeMyTripJobs(null, 'Acme'), []);
  assert.deepEqual(parseMakeMyTripJobs({ allJobs: null }, 'Acme'), []);
  assert.deepEqual(parseMakeMyTripJobs({ allJobs: [] }, 'Acme'), []);
  assert.throws(() => parseMakeMyTripJobs({ error: 'nope' }, 'Acme'), /error/);
});

test('fetch makes one request with redirect:error', async () => {
  const calls = [];
  const ctx = { sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return { allJobs: [row('a1')] }; } };
  const jobs = await makemytrip.fetch({ name: 'Acme', provider: 'makemytrip' }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.redirect, 'error');
});

test('a fetch rejection propagates unwrapped', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  const ctx = { sleep: async () => {}, fetchJson: async () => { throw boom; } };
  await assert.rejects(makemytrip.fetch({ name: 'Acme' }, ctx), e => e === boom);
});
