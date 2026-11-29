import test from 'node:test';
import assert from 'node:assert/strict';
import zwayam, { parseZwayamResponse } from '../../sources/providers/zwayam.mjs';
import { BROWSER_LIKE_USER_AGENT } from '../../sources/providers/_http.mjs';

const BASE = 'https://careers.example.com/acme/jobview/';
const ENTRY = {
  name: 'Acme',
  provider: 'zwayam',
  api_url: 'https://api.example.com/jobs/search',
  zwayam_domain: 'careers.example.com',
  company_id: 'MTIzNDU=',
  zwayam_path: 'acme',
};

const hit = (id, over = {}) => ({
  _id: String(id),
  _source: {
    id,
    jobTitle: `Engineer ${id}`,
    jobUrl: `engineer-${id}-pune-2026010203040506`,
    location: 'Pune, India;Austin, USA',
    createdDate: 1767322800000,
    mediumDescription: '<p>Build things.</p>',
    primaryRecruiterName: 'Should Never Appear',
    primaryRecruiterEmailId: 'recruiter@example.com',
    ...over,
  },
});
const page = (hits, totalCount, hasMoreData) => ({ data: { data: hits, totalCount, hasMoreData } });
const hits = (n, start = 1) => Array.from({ length: n }, (_, i) => hit(start + i));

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
const offsetOf = (call) => JSON.parse(/name="filterCri"\r\n\r\n(.*)\r\n/.exec(call.opts.body)[1]).paginationStartNo;

test('id, explicit-only, required config', async () => {
  assert.equal(zwayam.id, 'zwayam');
  assert.equal(zwayam.detect, undefined);
  await assert.rejects(zwayam.fetch({ name: 'Acme', api_url: ENTRY.api_url }, mockCtx([])), /required/);
});

test('normalizes a row: tenant-path URL, location, date, description, no recruiter fields', () => {
  const { jobs, total, rows, hasMore } = parseZwayamResponse(page([hit(7)], 1, false), 'Acme', BASE);
  assert.deepEqual([total, rows, hasMore], [1, 1, false]);
  assert.deepEqual(jobs, [{
    title: 'Engineer 7',
    url: 'https://careers.example.com/acme/jobview/engineer-7-pune-2026010203040506',
    company: 'Acme',
    location: 'Pune, India | Austin, USA',
    postedAt: 1767322800000,
    description: 'Build things.',
  }]);
});

test('drops rows without a title or slug; bad date and empty description are omitted', () => {
  const { jobs, rows } = parseZwayamResponse(page([
    hit(1, { jobTitle: '  ' }),
    hit(2, { jobUrl: null }),
    hit(3, { jobUrl: '\uD800' }),
    hit(4, { createdDate: 'not a date', mediumDescription: null, location: null, locationSeparatedbySlash: 'Remote' }),
  ], 4, false), 'Acme', BASE);
  assert.equal(rows, 4);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal('description' in jobs[0], false);
  assert.equal(jobs[0].location, 'Remote');
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseZwayamResponse(null, 'Acme', BASE).jobs, []);
  assert.deepEqual(parseZwayamResponse(page([], 0, false), 'Acme', BASE).jobs, []);
  assert.throws(() => parseZwayamResponse({ somethingElse: 1 }, 'Acme', BASE), /somethingElse/);
});

test('fetch walks by rows returned, with browser UA, tenant body and redirect:error', async () => {
  // A 9-row tenant: offsets must go 0, 9, 18 — not 0, 10, 20.
  const ctx = mockCtx([page(hits(9), 21, true), page(hits(9, 10), 21, true), page(hits(3, 19), 21, false)]);
  const jobs = await zwayam.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 21);
  assert.deepEqual(ctx.calls.map(offsetOf), [0, 9, 18]);
  for (const c of ctx.calls) {
    assert.equal(c.url, ENTRY.api_url);
    assert.equal(c.opts.method, 'POST');
    assert.equal(c.opts.redirect, 'error');
    assert.equal(c.opts.headers['User-Agent'], BROWSER_LIKE_USER_AGENT);
    assert.equal(c.opts.headers.Origin, 'https://careers.example.com');
    assert.match(c.opts.body, /name="domain"\r\n\r\ncareers\.example\.com\r\n/);
    assert.match(c.opts.body, /name="companyId"\r\n\r\nMTIzNDU=\r\n/);
  }
});

test('no zwayam_path: job links sit at the domain root', async () => {
  const { zwayam_path, ...rootEntry } = ENTRY;
  const jobs = await zwayam.fetch(rootEntry, mockCtx([page([hit(1)], 1, false)]));
  assert.equal(jobs[0].url, 'https://careers.example.com/jobview/engineer-1-pune-2026010203040506');
});

test('stops on totalCount even when hasMoreData stays true, and on an empty page', async () => {
  let ctx = mockCtx([page(hits(10), 10, true), page(hits(10, 11), 10, true)]);
  await zwayam.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 1);
  ctx = mockCtx([page(hits(10), null, true), page([], null, true), page(hits(10, 11), null, true)]);
  await zwayam.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 2);
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  let n = 0;
  const full = () => page(hits(10, (n += 10)), 1_000_000, true);
  const ctx = mockCtx([full(), full(), full(), full()]);
  await zwayam.fetch({ ...ENTRY, max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes exactly one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([page(hits(10), 900, true), page(hits(10, 11), 900, true)], { maxPages: 1 });
  await zwayam.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(zwayam.fetch(ENTRY, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await zwayam.fetch(ENTRY, mockCtx([page(hits(10), 900, true), err]));
  assert.equal(jobs.length, 10);
});

test('rows the parser rejects as non-jobs (title "NA") do not read as a shortfall (Info Edge 283 of 298)', async () => {
  const rows = [...hits(8), hit(9, { jobTitle: 'NA' }), hit(10, { jobTitle: 'NA' })];
  const jobs = await zwayam.fetch(ENTRY, mockCtx([page(rows, 10, false)]));
  assert.equal(jobs.length, 8);
  assert.equal(jobs.total_reported, 8);
  assert.equal(jobs.truncated, false);
});
