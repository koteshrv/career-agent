import test from 'node:test';
import assert from 'node:assert/strict';
import dover, { parseDoverJobs, resolveSlug } from '../../sources/providers/dover.mjs';

const GUID = '0f0f0f0f-1111-2222-3333-444444444444';
const job = (id, over = {}) => ({
  id, title: `Founding Engineer ${id}`, is_published: true, is_sample: false,
  locations: [{ name: 'United States' }, { name: 'Remote' }], ...over,
});
const groups = (jobs) => [{ id: null, name: 'Ungrouped', jobs }];
function mockCtx({ info = { id: GUID, slug: 'acme', name: 'Acme' }, jobs = groups([job('a1')]) } = {}) {
  const calls = [];
  const reply = (v) => { if (v instanceof Error) throw v; return v; };
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return reply(url.includes('careers-page-slug') ? info : jobs); } };
}
const entry = { name: 'Acme', careers_url: 'https://app.dover.com/jobs/acme' };

test('id, detect and slug allowlist', () => {
  assert.equal(dover.id, 'dover');
  assert.equal(dover.detect(entry).url, 'https://app.dover.com/jobs/acme');
  assert.equal(resolveSlug({ careers_url: 'https://app.dover.com/jobs/Acme/extra' }), 'acme');
  for (const bad of [null, {}, { careers_url: 'http://app.dover.com/jobs/acme' }, { careers_url: 'https://evil.example/jobs/acme' }, { careers_url: 'https://app.dover.com.evil.example/jobs/acme' }, { careers_url: 'https://app.dover.com/acme' }, { careers_url: 'https://app.dover.com/jobs/' }, { careers_url: 'https://app.dover.com/jobs/%2e%2e' }, { careers_url: 'nope' }, { careers_url: 7 }]) {
    assert.equal(dover.detect(bad), null);
  }
});

test('normalizes rows; drops unpublished, sample, broken and duplicate ones', () => {
  const jobs = parseDoverJobs([
    { name: 'Eng', jobs: [job('a1'), job('a1'), job('a2', { is_published: false }), job('a3', { is_sample: true }), job('', {}), job('\uD800'), null, job('a4', { title: '', }), job('a5', { locations: null })] },
    { name: 'broken', jobs: 'nope' },
    null,
  ], 'Acme', 'acme');
  assert.deepEqual(jobs[0], {
    title: 'Founding Engineer a1', url: 'https://app.dover.com/apply/acme/a1', company: 'Acme',
    location: 'United States | Remote',
  });
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].location, '');
});

test('empty body is an empty board; a non-array shape throws', () => {
  assert.deepEqual(parseDoverJobs(null, 'Acme', 'acme'), []);
  assert.deepEqual(parseDoverJobs([], 'Acme', 'acme'), []);
  assert.deepEqual(parseDoverJobs(groups([]), 'Acme', 'acme'), []);
  assert.throws(() => parseDoverJobs({ detail: 'x' }, 'Acme', 'acme'), /detail/);
});

test('fetch: slug then job-groups, both with redirect:error', async () => {
  const ctx = mockCtx();
  assert.equal((await dover.fetch(entry, ctx)).length, 1);
  assert.deepEqual(ctx.calls.map((c) => c.url), [
    'https://app.dover.com/api/v1/careers-page-slug/acme',
    `https://app.dover.com/api/v1/job-groups/${GUID}/job-groups`,
  ]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('fails loud before or without the jobs request when the slug or client id is unusable', async () => {
  const bad = mockCtx();
  await assert.rejects(dover.fetch({ name: 'Acme', careers_url: 'https://evil.example/jobs/acme' }, bad), /cannot derive/);
  assert.equal(bad.calls.length, 0);

  const noId = mockCtx({ info: { detail: 'Not found' } });
  await assert.rejects(dover.fetch(entry, noId), /no client id/);
  assert.equal(noId.calls.length, 1);

  const badId = mockCtx({ info: { id: '../etc' } });
  await assert.rejects(dover.fetch(entry, badId), /no client id/);
  assert.equal(badId.calls.length, 1);

  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(dover.fetch(entry, mockCtx({ info: boom })), (e) => e === boom);
});
