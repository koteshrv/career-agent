import test from 'node:test';
import assert from 'node:assert/strict';
import publicis, { parsePublicisSapientResponse } from '../../sources/providers/publicis-sapient.mjs';

const doc = (id, over = {}) => ({
  id: `2026-${id}`,
  jobId: `2026-${id}`,
  name: `Engineer ${id}`,
  city: 'Springfield',
  countryName: 'Freedonia',
  displayLocation: 'Springfield, Freedonia',
  jobUrl: `https://ats.example.com/jobs/${id}/job/login`,
  releasedDate: '2026-01-02T03:04:05Z',
  jobDetailUrl: `/job-details/2026-${id}-engineer-${id}-springfield`,
  ...over,
});
const page = (docs, numFound) => ({ responseHeader: {}, response: { numFound, start: 0, docs } });
const fullPage = (offset = 0) => Array.from({ length: 400 }, (_, i) => doc(offset + i + 1));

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
  assert.equal(publicis.id, 'publicis-sapient');
  assert.ok(publicis.detect({ provider: 'publicis-sapient' })?.url);
  assert.equal(publicis.detect({ careers_url: 'https://careers.publicissapient.com/job-search' }), null);
  assert.equal(publicis.detect(null), null);
});

test('normalizes a page: own-site detail URL, display location, released date', () => {
  const { jobs, total } = parsePublicisSapientResponse(page([doc(101)], 1), 'Acme');
  assert.equal(total, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 101',
    url: 'https://careers.publicissapient.com/job-details/2026-101-engineer-101-springfield',
    company: 'Acme',
    location: 'Springfield, Freedonia',
    postedAt: Date.parse('2026-01-02T03:04:05Z'),
  }]);
});

test('drops rows without a title or a well-formed detail path; bad date and missing displayLocation degrade', () => {
  const { jobs } = parsePublicisSapientResponse(page([
    doc(1, { name: '  ' }),
    doc(2, { jobDetailUrl: null }),
    doc(3, { jobDetailUrl: '//evil.example.com/job-details/x' }),
    doc(4, { jobDetailUrl: '/job-details/\uD800' }),
    doc(5, { releasedDate: 'not a date', displayLocation: undefined }),
  ], 5), 'Acme');
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].url, /2026-5-/);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal(jobs[0].location, 'Springfield, Freedonia');
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parsePublicisSapientResponse(null, 'Acme').jobs, []);
  assert.deepEqual(parsePublicisSapientResponse(page([], 0), 'Acme').jobs, []);
  assert.throws(() => parsePublicisSapientResponse({ somethingElse: 1 }, 'Acme'), /somethingElse/);
});

test('fetch paginates to numFound with redirect:error on every request', async () => {
  const ctx = mockCtx([page(fullPage(), 402), page([doc(900), doc(901)], 402)]);
  const jobs = await publicis.fetch({ name: 'Acme', provider: 'publicis-sapient' }, ctx);
  assert.equal(jobs.length, 402);
  assert.equal(ctx.calls.length, 2);
  for (const c of ctx.calls) {
    assert.equal(c.opts.redirect, 'error');
    assert.equal(new URL(c.url).host, 'careers.publicissapient.com');
  }
  assert.equal(new URL(ctx.calls[0].url).searchParams.get('country'), null);
  assert.equal(new URL(ctx.calls[1].url).searchParams.get('start'), '400');
});

test('publicis.country becomes the site country filter', async () => {
  const ctx = mockCtx([page([doc(1)], 1)]);
  await publicis.fetch({ name: 'Acme', publicis: { country: 'Freedonia' } }, ctx);
  assert.equal(new URL(ctx.calls[0].url).searchParams.get('country'), 'Freedonia');
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const ctx = mockCtx([page(fullPage(), 1e6), page(fullPage(400), 1e6), page(fullPage(800), 1e6), page(fullPage(1200), 1e6)]);
  await publicis.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes exactly one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([page(fullPage(), 900), page(fullPage(400), 900)], { maxPages: 1 });
  await publicis.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(publicis.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await publicis.fetch({ name: 'Acme' }, mockCtx([page(fullPage(), 900), err]));
  assert.equal(jobs.length, 400);
});
