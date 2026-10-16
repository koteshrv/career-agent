import test from 'node:test';
import assert from 'node:assert/strict';
import goldman, { parseGoldmanResponse } from '../../sources/providers/goldman-sachs.mjs';

const item = (id, over = {}) => ({
  roleId: `${id}_GS_MID_CAREER`,
  jobTitle: `Engineer ${id}`,
  locations: [
    { primary: false, state: null, country: 'United States', city: 'Dallas' },
    { primary: true, state: 'Karnataka', country: 'India', city: 'Bengaluru' },
  ],
  lastPostedDate: '2026-01-02T03:04:05.000Z',
  externalSource: { sourceId: id },
  ...over,
});
const page = (items, totalCount) => ({ data: { roleSearch: { totalCount, items } } });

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
  assert.equal(goldman.id, 'goldman-sachs');
  assert.ok(goldman.detect({ provider: 'goldman-sachs' })?.url);
  assert.equal(goldman.detect({ careers_url: 'https://higher.gs.com/results' }), null);
  assert.equal(goldman.detect(null), null);
});

test('normalizes a page: primary location first, role URL from sourceId', () => {
  const { jobs, total } = parseGoldmanResponse(page([item(101)], 1), 'Acme');
  assert.equal(total, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 101',
    url: 'https://higher.gs.com/roles/101',
    company: 'Acme',
    location: 'Bengaluru, Karnataka, India | Dallas, United States',
    postedAt: Date.parse('2026-01-02T03:04:05.000Z'),
  }]);
});

test('drops rows without a title or id, keeps the rest; bad date is omitted', () => {
  const { jobs } = parseGoldmanResponse(page([
    item(1, { jobTitle: '  ' }),
    item(2, { externalSource: null }),
    item('\uD800'),
    item(3, { lastPostedDate: 'not a date' }),
  ], 4), 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://higher.gs.com/roles/3');
  assert.equal(jobs[0].postedAt, undefined);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseGoldmanResponse(null, 'Acme').jobs, []);
  assert.deepEqual(parseGoldmanResponse(page([], 0), 'Acme').jobs, []);
  assert.throws(() => parseGoldmanResponse({ data: { somethingElse: 1 } }, 'Acme'), /somethingElse/);
});

test('fetch paginates to totalCount with redirect:error on every request', async () => {
  const full = Array.from({ length: 100 }, (_, i) => item(i + 1));
  const ctx = mockCtx([page(full, 130), page([item(500), item(501)], 130)]);
  const jobs = await goldman.fetch({ name: 'Acme', provider: 'goldman-sachs' }, ctx);
  assert.equal(jobs.length, 102);
  assert.equal(ctx.calls.length, 2);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.equal(JSON.parse(ctx.calls[1].opts.body).variables.searchQueryInput.page.pageNumber, 1);
});

test('goldman.location becomes the site LOCATION filter', async () => {
  const ctx = mockCtx([page([item(1)], 1)]);
  await goldman.fetch({ name: 'Acme', goldman: { location: 'India' } }, ctx);
  const filters = JSON.parse(ctx.calls[0].opts.body).variables.searchQueryInput.filters;
  assert.equal(filters[0].filterCategoryType, 'LOCATION');
  assert.equal(filters[0].filters[0].filter, 'India');
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const full = () => page(Array.from({ length: 100 }, (_, i) => item(Math.random() + i)), 1_000_000);
  const ctx = mockCtx([full(), full(), full(), full()]);
  await goldman.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes exactly one request and rejections propagate unwrapped', async () => {
  const full = page(Array.from({ length: 100 }, (_, i) => item(i + 1)), 900);
  const ctx = mockCtx([full, full], { maxPages: 1 });
  await goldman.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(goldman.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected', async () => {
  const full = page(Array.from({ length: 100 }, (_, i) => item(i + 1)), 900);
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await goldman.fetch({ name: 'Acme' }, mockCtx([full, err]));
  assert.equal(jobs.length, 100);
});
