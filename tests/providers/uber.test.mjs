import test from 'node:test';
import assert from 'node:assert/strict';
import uber, { parseUberResponse } from '../../sources/providers/uber.mjs';

const item = (id, over = {}) => ({
  Id: String(id),
  Reference: String(id),
  Title: `Engineer ${id}`,
  DisplayDate: '2026-01-02T03:04:05Z',
  Description: '<!DOCTYPE html> <html> <head> <title><p> Cleaned Document </p></title> </head> <body> <p> <strong> About the role </strong> </p> <p> Build things &amp; ship them. </p> </body> </html>',
  Locations: [
    { City: 'Springfield', Region: 'Illinois', Country: 'United States', Address: 'Springfield, IL, USA' },
    { City: 'Pune', Region: null, Country: 'India', Address: '' },
  ],
  Urls: [{ Culture: 'en-us', Url: `/en/jobs/${id}/`, IsDefault: true }],
  ...over,
});
const page = (jobs, totalPages, pageNo = 1) => ({ jobs, totalPages, totalJobs: totalPages * 10, page: pageNo, pageSize: 10 });
const ten = (start) => Array.from({ length: 10 }, (_, i) => item(start + i));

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
  assert.equal(uber.id, 'uber');
  assert.ok(uber.detect({ provider: 'uber' })?.url);
  assert.equal(uber.detect({ careers_url: 'https://jobs.uber.com/en/jobs/' }), null);
  assert.equal(uber.detect(null), null);
});

test('normalizes a page: address locations, job URL from Id, description without the <head> junk', () => {
  const { jobs, totalPages } = parseUberResponse(page([item(101)], 1), 'Acme');
  assert.equal(totalPages, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 101',
    url: 'https://jobs.uber.com/en/jobs/101/',
    company: 'Acme',
    location: 'Springfield, IL, USA | Pune, India',
    postedAt: Date.parse('2026-01-02T03:04:05Z'),
    description: 'About the role Build things & ship them.',
  }]);
});

test('drops rows without a title or id, keeps the rest; bad date and empty description are omitted', () => {
  const { jobs } = parseUberResponse(page([
    item(1, { Title: '  ' }),
    item(2, { Id: null }),
    item('\uD800'),
    item(3, { DisplayDate: 'not a date', Description: null, Locations: null }),
  ], 1), 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://jobs.uber.com/en/jobs/3/');
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal(jobs[0].location, '');
  assert.ok(!('description' in jobs[0]));
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseUberResponse(null, 'Acme').jobs, []);
  assert.deepEqual(parseUberResponse({ jobs: null }, 'Acme').jobs, []);
  assert.deepEqual(parseUberResponse(page([], 0), 'Acme').jobs, []);
  assert.throws(() => parseUberResponse({ somethingElse: 1 }, 'Acme'), /somethingElse/);
});

test('fetch walks 1-based pages to totalPages with redirect:error on every request', async () => {
  const ctx = mockCtx([page(ten(1), 2, 1), page([item(500), item(501)], 2, 2), page(ten(900), 2, 3)]);
  const jobs = await uber.fetch({ name: 'Acme', provider: 'uber' }, ctx);
  assert.equal(jobs.length, 12);
  assert.deepEqual(ctx.calls.map(c => c.url), [
    'https://jobs.uber.com/api/jobs/search/?page=1',
    'https://jobs.uber.com/api/jobs/search/?page=2',
  ]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('an empty page ends the walk even when totalPages claims more', async () => {
  const ctx = mockCtx([page(ten(1), 99), page([], 99), page(ten(50), 99)]);
  const jobs = await uber.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 10);
  assert.equal(ctx.calls.length, 2);
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const ctx = mockCtx([page(ten(1), 1_000_000), page(ten(11), 1_000_000), page(ten(21), 1_000_000), page(ten(31), 1_000_000)]);
  await uber.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes exactly one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([page(ten(1), 59), page(ten(11), 59)], { maxPages: 1 });
  await uber.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(uber.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await uber.fetch({ name: 'Acme' }, mockCtx([page(ten(1), 59), err]));
  assert.equal(jobs.length, 10);
});
