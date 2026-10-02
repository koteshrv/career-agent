import test from 'node:test';
import assert from 'node:assert/strict';
import urbancompany, { parseUrbanCompanyResponse } from '../../sources/providers/urbancompany.mjs';

const row = (id, over = {}) => ({
  job_id: id,
  job_code: 'ACM-1',
  parent_department: 'Business',
  location: ['Delhi, India', 'Bangalore, Karnataka, India'],
  location_city: ['Delhi', 'Bangalore'],
  job_title: `Manager ${id}`,
  job_description: '<p><span style="color: rgba(0, 0, 0, 1)">Run &amp; grow</span></p><p>the category.</p>',
  apply_url: `https://acme.example.com/job/publicjobs/${id}?utm_source=CareerPage`,
  ...over,
});

// Mock transport: records every call, replies from a queue, never waits.
function mockCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

test('id and explicit-only detect', () => {
  assert.equal(urbancompany.id, 'urbancompany');
  assert.ok(urbancompany.detect({ provider: 'urbancompany' })?.url);
  assert.equal(urbancompany.detect({ careers_url: 'https://careers.urbancompany.com/jobs' }), null);
  assert.equal(urbancompany.detect(null), null);
});

test('normalizes a row: careers-site URL from job_id, joined locations, text description', () => {
  assert.deepEqual(parseUrbanCompanyResponse({ jobs: [row('abc-123')] }, 'Acme'), [{
    title: 'Manager abc-123',
    url: 'https://careers.urbancompany.com/jobDetail?id=abc-123',
    company: 'Acme',
    location: 'Delhi, India | Bangalore, Karnataka, India',
    description: 'Run & grow the category.',
  }]);
});

test('drops rows without a title or id, keeps the rest; odd fields degrade to empty', () => {
  const jobs = parseUrbanCompanyResponse({ jobs: [
    row('a', { job_title: '  ' }),
    row(''),
    row(null),
    row('\uD800'),
    null,
    row('b c', { location: null, job_description: null }),
  ] }, 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://careers.urbancompany.com/jobDetail?id=b%20c');
  assert.equal(jobs[0].location, '');
  assert.equal('description' in jobs[0], false);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseUrbanCompanyResponse(null, 'Acme'), []);
  assert.deepEqual(parseUrbanCompanyResponse({}, 'Acme'), []);
  assert.deepEqual(parseUrbanCompanyResponse({ jobs: null }, 'Acme'), []);
  assert.deepEqual(parseUrbanCompanyResponse({ jobs: [] }, 'Acme'), []);
  assert.throws(() => parseUrbanCompanyResponse({ somethingElse: 1 }, 'Acme'), /somethingElse/);
  assert.throws(() => parseUrbanCompanyResponse({ jobs: 'nope' }, 'Acme'), /not an array/);
});

test('fetch: one POST with an empty JSON body and redirect:error', async () => {
  const ctx = mockCtx([{ jobs: [row('a'), row('b')] }]);
  const jobs = await urbancompany.fetch({ name: 'Acme', provider: 'urbancompany' }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, 'https://www.urbanclap.com/api/v2/platform-gateway/getAllJobs');
  assert.equal(ctx.calls[0].opts.method, 'POST');
  assert.equal(ctx.calls[0].opts.body, '{}');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('probe: one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([{ jobs: [row('a')] }], { maxPages: 1 });
  await urbancompany.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(urbancompany.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});
