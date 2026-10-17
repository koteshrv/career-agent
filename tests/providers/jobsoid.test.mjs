import test from 'node:test';
import assert from 'node:assert/strict';
import jobsoid, { parseJobsoidJobs, resolveOrigin } from '../../sources/providers/jobsoid.mjs';

const ORIGIN = 'https://acme.jobsoid.com';
const row = (id, over = {}) => ({
  id, title: `Engineer ${id}`, description: '<p>Build &amp; ship</p>', postedDate: '2026-01-02T03:04:05.000',
  location: { city: 'Panaji', state: 'Goa', country: 'India' },
  hostedUrl: `${ORIGIN}/j/${id}/engineer-${id}`, ...over,
});
function mockCtx({ jobs = [] } = {}) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); if (jobs instanceof Error) throw jobs; return jobs; } };
}
const entry = { name: 'Acme', careers_url: 'https://acme.jobsoid.com/' };

test('id, detect and tenant allowlist', () => {
  assert.equal(jobsoid.id, 'jobsoid');
  assert.equal(jobsoid.detect(entry).url, `${ORIGIN}/api/v1/jobs`);
  assert.equal(resolveOrigin({ careers_url: 'https://Acme.jobsoid.com/jobs' }), ORIGIN);
  for (const bad of [null, {}, { careers_url: 'http://acme.jobsoid.com/' }, { careers_url: 'https://acme.jobsoid.com.evil.example/' }, { careers_url: 'https://www.jobsoid.com/' }, { careers_url: 'https://demo.jobsoid.com/' }, { careers_url: 'https://acme.jobsoid.com:8443/' }, { careers_url: 'nope' }, { careers_url: 7 }]) {
    assert.equal(jobsoid.detect(bad), null);
  }
});

test('normalizes rows; drops broken and duplicate ones', () => {
  const jobs = parseJobsoidJobs([row(5), row(5), row(6, { title: '' }), row('\uD800', { hostedUrl: 'nope' }), null, row(7, { location: null, postedDate: 'bad', description: '' })], 'Acme', ORIGIN);
  assert.deepEqual(jobs[0], {
    title: 'Engineer 5', url: `${ORIGIN}/j/5/engineer-5`, company: 'Acme',
    location: 'Panaji, Goa, India', postedAt: Date.parse('2026-01-02T03:04:05.000'), description: 'Build & ship',
  });
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].location, '');
  assert.equal(jobs[1].postedAt, undefined);
  assert.equal(jobs[1].description, undefined);
});

test('a foreign or broken hostedUrl falls back to a tenant-built URL', () => {
  const [offsite] = parseJobsoidJobs([row(9, { hostedUrl: 'https://evil.example/j/9' })], 'Acme', ORIGIN);
  assert.equal(offsite.url, `${ORIGIN}/j/9`);
  const [missing] = parseJobsoidJobs([row(10, { hostedUrl: undefined })], 'Acme', ORIGIN);
  assert.equal(missing.url, `${ORIGIN}/j/10`);
});

test('empty body is an empty board; a non-array shape throws', () => {
  assert.deepEqual(parseJobsoidJobs(null, 'Acme', ORIGIN), []);
  assert.deepEqual(parseJobsoidJobs([], 'Acme', ORIGIN), []);
  assert.throws(() => parseJobsoidJobs({ message: 'x' }, 'Acme', ORIGIN), /message/);
});

test('fetch: one request with redirect:error; guard throws before any request', async () => {
  const ctx = mockCtx({ jobs: [row(1)] });
  assert.equal((await jobsoid.fetch(entry, ctx)).length, 1);
  assert.deepEqual(ctx.calls.map((c) => c.url), [`${ORIGIN}/api/v1/jobs`]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');

  const bad = mockCtx();
  await assert.rejects(jobsoid.fetch({ name: 'Acme', careers_url: 'https://evil.example/' }, bad), /cannot derive/);
  assert.equal(bad.calls.length, 0);

  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(jobsoid.fetch(entry, mockCtx({ jobs: boom })), (e) => e === boom);
});
