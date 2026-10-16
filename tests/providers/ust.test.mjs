import test from 'node:test';
import assert from 'node:assert/strict';
import ust, { parseUstResponse } from '../../sources/providers/ust.mjs';

const result = (id, over = {}, rawOver = {}) => ({
  title: `Engineer ${id}`,
  clickUri: `https://www.example.com/jobs/${id}`,
  raw: {
    jobid: String(id),
    jobtitle: `Engineer ${id}`,
    city: ['Springfield', 'Shelbyville'],
    country: 'Freedonia',
    data: '<p>Build <b>things</b> &amp; ship them</p>',
    ...rawOver,
  },
  ...over,
});
const page = (results, totalCount) => ({ totalCount, results });
const fullPage = () => Array.from({ length: 200 }, (_, i) => result(i + 1));
const TOKEN = { token: 'tok-123' };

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
  assert.equal(ust.id, 'ust');
  assert.ok(ust.detect({ provider: 'ust' })?.url);
  assert.equal(ust.detect({ careers_url: 'https://www.ust.com/en/jobsearch' }), null);
  assert.equal(ust.detect(null), null);
});

test('normalizes a page: hash job URL (not clickUri), one location per city, plain-text JD', () => {
  const { jobs, total, rows } = parseUstResponse(page([result(101)], 1), 'Acme');
  assert.equal(total, 1);
  assert.equal(rows, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 101',
    url: 'https://www.ust.com/en/jobsearch?jobid=101#jobid=101',
    company: 'Acme',
    location: 'Springfield, Freedonia | Shelbyville, Freedonia',
    postedAt: undefined,
    description: 'Build things & ship them',
  }]);
});

test('drops rows without a title or jobid, keeps the rest; date and location fallbacks', () => {
  const { jobs } = parseUstResponse(page([
    result(1, { title: '  ' }, { jobtitle: '' }),
    result(2, {}, { jobid: null }),
    result(3, {}, { jobid: '\uD800' }),
    result(4, { raw: null }),
    result(5, { title: null }, { city: null, data: null, date_posted: 'not a date' }),
    result(6, {}, { city: 'Ogdenville', country: null, date_posted: '2026-01-02T03:04:05.000Z' }),
  ], 6), 'Acme');
  assert.deepEqual(jobs.map(j => j.url), [
    'https://www.ust.com/en/jobsearch?jobid=5#jobid=5',
    'https://www.ust.com/en/jobsearch?jobid=6#jobid=6',
  ]);
  assert.equal(jobs[0].title, 'Engineer 5'); // falls back to raw.jobtitle
  assert.equal(jobs[0].location, 'Freedonia');
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal('description' in jobs[0], false);
  assert.equal(jobs[1].location, 'Ogdenville');
  assert.equal(jobs[1].postedAt, Date.parse('2026-01-02T03:04:05.000Z'));
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseUstResponse(null, 'Acme').jobs, []);
  assert.deepEqual(parseUstResponse({}, 'Acme').jobs, []);
  assert.deepEqual(parseUstResponse(page([], 0), 'Acme').jobs, []);
  assert.throws(() => parseUstResponse({ somethingElse: 1 }, 'Acme'), /somethingElse/);
});

test('fetch gets a token, then pages by offset with the bearer and redirect:error on every request', async () => {
  const ctx = mockCtx([TOKEN, page(fullPage(), 230), page([result(500), result(501)], 230)]);
  const jobs = await ust.fetch({ name: 'Acme', provider: 'ust' }, ctx);
  assert.equal(jobs.length, 202);
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(ctx.calls.length, 3);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.match(ctx.calls[0].url, /^https:\/\/www\.ust\.com\/services\/search\?currentDate=\d+$/);
  for (const c of ctx.calls.slice(1)) {
    assert.equal(c.opts.method, 'POST');
    assert.equal(c.opts.headers.authorization, 'Bearer tok-123');
    assert.equal('sortCriteria' in JSON.parse(c.opts.body), false);
  }
  assert.equal(JSON.parse(ctx.calls[1].opts.body).firstResult, 0);
  assert.equal(JSON.parse(ctx.calls[2].opts.body).firstResult, 200);
});

test('a token response without a token fails before any search request', async () => {
  const ctx = mockCtx([{}]);
  await assert.rejects(ust.fetch({ name: 'Acme' }, ctx), /token/);
  assert.equal(ctx.calls.length, 1);
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const full = () => page(Array.from({ length: 200 }, (_, i) => result(Math.random() + i)), 1_000_000);
  const ctx = mockCtx([TOKEN, full(), full(), full(), full()]);
  await ust.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 4); // token + 3 pages
});

test('probe: ctx.maxPages 1 makes exactly one list request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([TOKEN, page(fullPage(), 900), page(fullPage(), 900)], { maxPages: 1 });
  await ust.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 2); // token + 1 page

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(ust.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
  await assert.rejects(ust.fetch({ name: 'Acme' }, mockCtx([TOKEN, boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected, without the max_pages warning', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await ust.fetch({ name: 'Acme' }, mockCtx([TOKEN, page(fullPage(), 900), err]));
  assert.equal(jobs.length, 200);
  assert.equal(warn.mock.calls.some(c => /max_pages/.test(String(c.arguments[0]))), false);
});
