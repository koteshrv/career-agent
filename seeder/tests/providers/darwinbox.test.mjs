import test from 'node:test';
import assert from 'node:assert/strict';
import darwinbox, { parseDarwinboxResponse, resolveTenant } from '../../sources/providers/darwinbox.mjs';

const ORIGIN = 'https://acme.darwinbox.in';
const entry = (over = {}) => ({ name: 'Acme', careers_url: `${ORIGIN}/ms/candidatev2/main/careers/allJobs`, ...over });
const tenant = { origin: ORIGIN, companyId: 'main' };

const item = (id, over = {}) => ({
  id: `a${id}`,
  title: `Engineer ${id}`,
  designation_name: 'Fallback Designation',
  jd: '&lt;p&gt;Build &amp;amp; ship widgets&lt;/p&gt;',
  officelocations_without_area: ['Pune, Maharashtra\r, India', 'Pune, Maharashtra\r, India', 'Austin, Texas\r, United States'],
  tool_tip_locations: ['ExampleCo Tower, Pune, Maharashtra, India'],
  locations: 'Multiple Locations',
  country: 'India',
  created_on: '2026-01-02T03:04:05.000Z',
  posted_on: 1767312000,
  // Present in the real payload; must never reach a Job.
  recruiter_name: 'Jane Doe',
  recruiter_email: 'jane@example.com',
  ...over,
});
const page = (data, job_counts) => ({ status: 'success', data, job_counts });
const items = (n, from = 1) => Array.from({ length: n }, (_, i) => item(from + i));

// Mock transport: records every call, replies from a queue, never waits.
function mockCtx(replies, extra = {}) {
  const calls = [];
  const primes = [];
  return {
    calls,
    primes,
    transport: 'http',
    sleep: async () => {},
    fetchResponse: async (url, opts) => {
      primes.push({ url, opts });
      const headers = new Headers();
      headers.append('set-cookie', '__cf_bm=abc123; path=/; HttpOnly; Secure');
      return new Response('<html></html>', { status: 200, headers });
    },
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

test('id and URL-pattern detect', () => {
  assert.equal(darwinbox.id, 'darwinbox');
  assert.equal(darwinbox.detect(entry()).url, `${ORIGIN}/ms/candidateapi/job/alljobs?companyId=main`);
  for (const careers_url of [
    'https://acme.example.com/ms/candidatev2/main/careers/allJobs', // untrusted host
    'https://darwinbox.in.example.com/careers',
    'http://acme.darwinbox.in/ms/candidatev2/main/careers/allJobs', // not https
    'not a url',
    null,
    42,
    undefined,
  ]) assert.equal(darwinbox.detect({ careers_url }), null);
  assert.equal(darwinbox.detect(null), null);
});

test('companyId: path segment, legacy link, default, override, bad value', () => {
  const cid = (careers_url, over) => resolveTenant({ careers_url, ...over })?.companyId;
  assert.equal(cid(`${ORIGIN}/ms/candidatev2/a1b2c3d4e5f6a7/careers/allJobs`), 'a1b2c3d4e5f6a7');
  assert.equal(cid(`${ORIGIN}/ms/candidate/a1b2c3d4e5f6a7/careers`), 'a1b2c3d4e5f6a7');
  assert.equal(cid(`${ORIGIN}/ms/candidate/careers`), 'main');
  assert.equal(cid(`${ORIGIN}/`), 'main');
  assert.equal(cid(`${ORIGIN}/ms/candidatev2/main/careers/allJobs`, { darwinbox: { companyId: 'b9' } }), 'b9');
  assert.equal(resolveTenant({ careers_url: `${ORIGIN}/`, darwinbox: { companyId: 'x/../y' } }), null);
});

test('normalizes a row: de-duplicated city-level locations, epoch-second date, decoded JD, no recruiter fields', () => {
  const { jobs, total, rows } = parseDarwinboxResponse(page([item(101)], 1), 'Acme', tenant);
  assert.equal(total, 1);
  assert.equal(rows, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 101',
    url: `${ORIGIN}/ms/candidatev2/main/careers/jobDetails/a101`,
    company: 'Acme',
    location: 'Pune, Maharashtra, India | Austin, Texas, United States',
    postedAt: 1767312000000,
    description: 'Build & ship widgets',
  }]);
});

test('field fallbacks: designation title, other location fields, created_on, empty JD omitted', () => {
  const { jobs } = parseDarwinboxResponse(page([
    item(1, { title: '', officelocations_without_area: [], posted_on: null, jd: '&lt;p&gt;&lt;br&gt;&lt;/p&gt;' }),
    item(2, { officelocations_without_area: [], tool_tip_locations: [], locations: 'Remote', created_on: 'not a date', posted_on: undefined }),
    item(3, { officelocations_without_area: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] }),
  ], 3), 'Acme', tenant);
  assert.equal(jobs[0].title, 'Fallback Designation');
  assert.equal(jobs[0].location, 'ExampleCo Tower, Pune, Maharashtra, India');
  assert.equal(jobs[0].postedAt, Date.parse('2026-01-02T03:04:05.000Z'));
  assert.equal('description' in jobs[0], false);
  assert.equal(jobs[1].location, 'Remote');
  assert.equal(jobs[1].postedAt, undefined);
  assert.equal(jobs[2].location, 'A | B | C | D | E (+2 more)');
});

test('drops rows without a title or usable id, keeps the rest', () => {
  const { jobs, rows } = parseDarwinboxResponse(page([
    item(1, { title: '  ', designation_name: '' }),
    item(2, { id: null }),
    item(3, { id: '\uD800' }),
    null,
    item(4),
  ], 5), 'Acme', tenant);
  assert.equal(rows, 5);
  assert.deepEqual(jobs.map(j => j.url), [`${ORIGIN}/ms/candidatev2/main/careers/jobDetails/a4`]);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  for (const body of [null, {}, [], { data: null }, page([], 0)]) {
    assert.deepEqual(parseDarwinboxResponse(body, 'Acme', tenant).jobs, []);
  }
  assert.throws(() => parseDarwinboxResponse({ somethingElse: 1 }, 'Acme', tenant), /somethingElse/);
  assert.throws(() => parseDarwinboxResponse({ data: 'nope' }, 'Acme', tenant), /expected data\[\]/);
});

test('allowlist guard throws before any request', async () => {
  const ctx = mockCtx([page([item(1)], 1)]);
  await assert.rejects(darwinbox.fetch({ name: 'Acme', careers_url: 'https://acme.example.com/ms/candidatev2/main/careers/allJobs' }, ctx), /darwinbox/);
  assert.equal(ctx.calls.length + ctx.primes.length, 0);
});

test('http transport: primes a cookie from the careers page and replays it, redirect:error everywhere', async () => {
  const ctx = mockCtx([page(items(50), 60), page(items(10, 51), 60)]);
  const jobs = await darwinbox.fetch(entry({ careers_url: `${ORIGIN}/ms/candidate/a1b2c3/careers` }), ctx);
  assert.equal(jobs.length, 60);
  assert.equal(jobs[0].url, `${ORIGIN}/ms/candidatev2/a1b2c3/careers/jobDetails/a1`);

  assert.equal(ctx.primes.length, 1);
  assert.equal(ctx.primes[0].url, `${ORIGIN}/ms/candidatev2/a1b2c3/careers/allJobs`);
  assert.equal(ctx.primes[0].opts.redirect, 'error');

  assert.equal(ctx.calls.length, 2);
  for (const [i, c] of ctx.calls.entries()) {
    assert.equal(c.url, `${ORIGIN}/ms/candidateapi/job/alljobs?companyId=a1b2c3`);
    assert.equal(c.opts.method, 'POST');
    assert.equal(c.opts.redirect, 'error');
    assert.equal(c.opts.headers.cookie, '__cf_bm=abc123');
    assert.equal(c.opts.headers.origin, ORIGIN);
    assert.deepEqual(JSON.parse(c.opts.body), { companyId: 'a1b2c3', page: i + 1, sort_option: 'new', limit: 50 });
  }
});

test('browser transport: no priming, no cookie header', async () => {
  const ctx = mockCtx([page([item(1)], 1)], { transport: 'browser' });
  const jobs = await darwinbox.fetch(entry(), ctx);
  assert.equal(jobs.length, 1);
  assert.equal(ctx.primes.length, 0);
  assert.equal('cookie' in ctx.calls[0].opts.headers, false);
});

test('a tenant that clamps limit is still walked to job_counts; an empty page ends a walk with no total', async () => {
  const clamped = mockCtx([page(items(10), 25), page(items(10, 11), 25), page(items(5, 21), 25)]);
  assert.equal((await darwinbox.fetch(entry(), clamped)).length, 25);
  assert.equal(clamped.calls.length, 3);

  const noTotal = mockCtx([{ data: items(50) }, { data: [] }]);
  assert.equal((await darwinbox.fetch(entry(), noTotal)).length, 50);
  assert.equal(noTotal.calls.length, 2);
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const full = n => page(items(50, n * 50 + 1), 1_000_000);
  const ctx = mockCtx([full(0), full(1), full(2), full(3)]);
  await darwinbox.fetch(entry({ max_pages: 3 }), ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes exactly one list request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([page(items(50), 900), page(items(50, 51), 900)], { maxPages: 1 });
  await darwinbox.fetch(entry(), ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 403; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(darwinbox.fetch(entry(), mockCtx([boom], { maxPages: 1 })), e => e === boom && e.message === 'budget');
});

test('a 403 on plain HTTP names the fix; a failure on a later page keeps the pages already collected', async () => {
  const refused = () => Object.assign(new Error('HTTP 403 Forbidden'), { status: 403 });
  await assert.rejects(darwinbox.fetch(entry(), mockCtx([refused()])), /"transport": "browser"/);
  await assert.rejects(darwinbox.fetch(entry(), mockCtx([refused()], { transport: 'browser' })), e => e.message === 'HTTP 403 Forbidden');

  const jobs = await darwinbox.fetch(entry(), mockCtx([page(items(50), 900), Object.assign(new Error('HTTP 404'), { status: 404 })]));
  assert.equal(jobs.length, 50);
  assert.equal(jobs.truncated, true);
  assert.equal(jobs.total_reported, 900);
});

test('dead tenant (500 "Invalid subdomain") fails fast with a clear message, no retries', async () => {
  let calls = 0;
  const ctx = {
    sleep: async () => {},
    fetchResponse: async () => new Response('', { status: 200 }),
    fetchJson: async () => { calls++; throw Object.assign(new Error('HTTP 500'), { status: 500, body: '{"status":"error","data":{"message":"Internal Server Error - Invalid subdomain: nope"}}' }); },
  };
  await assert.rejects(
    darwinbox.fetch({ name: 'Nope', careers_url: 'https://nope.darwinbox.in/ms/candidatev2/main/careers/allJobs' }, ctx),
    /does not exist.*Invalid subdomain/);
  assert.equal(calls, 1);
});
