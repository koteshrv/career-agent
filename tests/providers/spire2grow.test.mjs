import test from 'node:test';
import assert from 'node:assert/strict';
import spire, { parseSpireResponse } from '../../sources/providers/spire2grow.mjs';

const ENTRY = { name: 'Acme', provider: 'spire2grow', careers_url: 'https://jobs.acme.example/jobs' };
const ORIGIN = 'https://jobs.acme.example';

const item = (id, over = {}) => ({
  id: `r_${id}`,
  displayId: String(id),
  jobTitle: `Engineer ${id}`,
  jobLocation: [
    { city: 'Springfield', state: 'Oregon', country: 'USA', fqLocationName: 'Springfield, Oregon, USA' },
    { city: 'Shelbyville', state: null, country: 'USA' },
  ],
  jobPosting: { startDate: 1767225600000, status: 'ACTIVE' },
  jobDescription: '<div>Build &amp; ship <b>widgets</b></div>',
  recruiter: { fullName: 'Jane Placeholder', emailId: 'jane@acme.example' },
  ...over,
});
const page = (entities, total) => ({ entities, total });
const fullPage = (start = 1) => Array.from({ length: 50 }, (_, i) => item(start + i));

// Mock transport: records every call, replies from a queue, never waits.
function mockCtx(replies, extra = {}) {
  const calls = [];
  const next = (url, opts) => {
    calls.push({ url, opts });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { calls, sleep: async () => {}, fetchText: async (u, o) => next(u, o), fetchJson: async (u, o) => next(u, o), ...extra };
}

test('id and explicit-only detect', () => {
  assert.equal(spire.id, 'spire2grow');
  assert.ok(spire.detect({ provider: 'spire2grow' })?.url);
  assert.equal(spire.detect({ careers_url: 'https://jobs.acme.example/jobs' }), null);
  assert.equal(spire.detect(null), null);
});

test('normalizes a row and never emits the recruiter', () => {
  const { jobs, total } = parseSpireResponse(page([item(101)], 1), 'Acme', ORIGIN);
  assert.equal(total, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 101',
    url: 'https://jobs.acme.example/jobs/101',
    company: 'Acme',
    location: 'Springfield, Oregon, USA | Shelbyville, USA',
    postedAt: 1767225600000,
    description: 'Build & ship widgets',
  }]);
  assert.doesNotMatch(JSON.stringify(jobs), /Placeholder|jane@|recruiter/i);
});

test('drops rows without a title or id, keeps the rest; bad date is omitted', () => {
  const { jobs } = parseSpireResponse(page([
    item(1, { jobTitle: '  ' }),
    item(2, { displayId: null }),
    item('\uD800'),
    null,
    item(3, { jobPosting: { startDate: 'soon' }, jobDescription: null, jobLocation: null }),
  ], 5), 'Acme', ORIGIN);
  assert.deepEqual(jobs, [{
    title: 'Engineer 3', url: 'https://jobs.acme.example/jobs/3', company: 'Acme', location: '', postedAt: undefined,
  }]);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  for (const body of [null, {}, { entities: null }, page([], 0)]) {
    assert.deepEqual(parseSpireResponse(body, 'Acme', ORIGIN).jobs, []);
  }
  assert.throws(() => parseSpireResponse({ somethingElse: 1 }, 'Acme', ORIGIN), /somethingElse/);
});

test('fetch resolves the workspace from the portal host, then pages with it as a header', async () => {
  const ctx = mockCtx(['ACME-1a2b3\n', page(fullPage(), 52), page([item(500), item(501)], 52)]);
  const jobs = await spire.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 52);
  assert.equal(ctx.calls.length, 3);
  assert.equal(ctx.calls[0].url, 'https://io.spire2grow.com/ies/v1/p/workspaceId?domain=jobs.acme.example');
  assert.match(ctx.calls[1].url, /\/requisition\/_search\?page=1&size=50/);
  assert.match(ctx.calls[2].url, /\/requisition\/_search\?page=2&size=50/);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  for (const c of ctx.calls.slice(1)) assert.equal(c.opts.headers.workspaceid, 'ACME-1a2b3');
});

test('a bad careers_url throws before any request; an unknown portal throws after one', async () => {
  for (const careers_url of [undefined, 'not a url', 'http://jobs.acme.example/jobs']) {
    const ctx = mockCtx([]);
    await assert.rejects(spire.fetch({ name: 'Acme', careers_url }, ctx), /careers_url/);
    assert.equal(ctx.calls.length, 0);
  }
  const ctx = mockCtx(['<html>not found</html>']);
  await assert.rejects(spire.fetch(ENTRY, ctx), /no workspace id for jobs\.acme\.example/);
  assert.equal(ctx.calls.length, 1);
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const ctx = mockCtx(['ACME-1a2b3', ...[1, 100, 200, 300].map(s => page(fullPage(s), 1_000_000))]);
  await spire.fetch({ ...ENTRY, max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 4); // workspace lookup + 3 pages
});

test('probe: ctx.maxPages 1 makes exactly one list request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx(['ACME-1a2b3', page(fullPage(), 900), page(fullPage(100), 900)], { maxPages: 1 });
  await spire.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 2);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(spire.fetch(ENTRY, mockCtx(['ACME-1a2b3', boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await spire.fetch(ENTRY, mockCtx(['ACME-1a2b3', page(fullPage(), 900), err]));
  assert.equal(jobs.length, 50);
});
