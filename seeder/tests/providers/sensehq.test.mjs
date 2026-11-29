import test from 'node:test';
import assert from 'node:assert/strict';
import sensehq, { extractTenant, parseSensePage } from '../../sources/providers/sensehq.mjs';

const row = (id, over = {}) => ({
  id,
  title: `Engineer ${id}`,
  location: 'Springfield, Ohio',
  created_on: 1767323045000,
  description_external: 'Build <b>things</b> &amp; ship them',
  office: { city: 'Springfield', state: null, country: null, name: 'Springfield, Ohio' },
  ...over,
});
const html = (rows, count, pageProps) => `<html><body><script id="__NEXT_DATA__" type="application/json">${
  JSON.stringify({ props: { pageProps: pageProps ?? { jobsData: { rows, count } } } })
}</script></body></html>`;
const fullPage = start => Array.from({ length: 10 }, (_, i) => row(start + i));

// Mock transport: records every call, replies from a queue, never waits.
function mockCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

const ENTRY = { name: 'Acme', careers_url: 'https://acme.sensehq.com/careers' };

test('id and URL-pattern detect', () => {
  assert.equal(sensehq.id, 'sensehq');
  assert.deepEqual(sensehq.detect(ENTRY), { url: 'https://acme.sensehq.com/careers' });
  assert.equal(extractTenant('https://ACME.sensehq.com/careers/jobs/1?x=1'), 'acme');
  for (const careers_url of [
    'https://acme.example.com/careers',
    'https://acme.sensehq.com.evil.example/careers',
    'https://evil.example/acme.sensehq.com',
    'https://a.b.sensehq.com/careers',
    'https://www.sensehq.com/careers',
    'https://sensehq.com/careers',
    'http://acme.sensehq.com/careers',
    'not a url',
    null,
    42,
    undefined,
  ]) assert.equal(sensehq.detect({ careers_url }), null, String(careers_url));
  assert.equal(sensehq.detect(null), null);
  assert.equal(sensehq.detect({}), null);
});

test('normalizes a page: tenant job URL, epoch date, plain-text description', () => {
  const { jobs, total, rows } = parseSensePage(html([row(101)], 1), 'acme', 'Acme');
  assert.equal(total, 1);
  assert.equal(rows, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 101',
    url: 'https://acme.sensehq.com/careers/jobs/101',
    company: 'Acme',
    location: 'Springfield, Ohio',
    postedAt: 1767323045000,
    description: 'Build things & ship them',
  }]);
});

test('drops rows without a title or id; falls back to the office for location; bad date omitted', () => {
  const { jobs, rows } = parseSensePage(html([
    row(1, { title: '  ' }),
    row(null),
    row('\uD800'),
    row(3, { location: null, created_on: 'not a date', description_external: null,
      office: { city: 'Shelbyville', state: 'Ohio', country: 'US' } }),
  ], 4), 'acme', 'Acme');
  assert.equal(rows, 4);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://acme.sensehq.com/careers/jobs/3');
  assert.equal(jobs[0].location, 'Shelbyville, Ohio, US');
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal('description' in jobs[0], false);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseSensePage('', 'acme', 'Acme').jobs, []);
  assert.deepEqual(parseSensePage(html([], 0), 'acme', 'Acme').jobs, []);
  assert.deepEqual(parseSensePage(html(null, null, { jobsData: null }), 'acme', 'Acme').jobs, []);
  assert.throws(() => parseSensePage(html(null, null, { somethingElse: 1 }), 'acme', 'Acme'), /somethingElse/);
  assert.throws(() => parseSensePage('<html>maintenance</html>', 'acme', 'Acme'), /__NEXT_DATA__/);
});

test('fetch walks 0-based pages to count with redirect:error on every request', async () => {
  const ctx = mockCtx([html(fullPage(1), 12), html([row(50), row(51)], 12)]);
  const jobs = await sensehq.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 12);
  assert.deepEqual(ctx.calls.map(c => c.url), [
    'https://acme.sensehq.com/careers?page=0',
    'https://acme.sensehq.com/careers?page=1',
  ]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('an empty page ends the walk when the count is missing', async () => {
  const ctx = mockCtx([html(fullPage(1), null), html([], null), html(fullPage(100), null)]);
  assert.equal((await sensehq.fetch(ENTRY, ctx)).length, 10);
  assert.equal(ctx.calls.length, 2);
});

test('host allowlist guard throws before any request', async () => {
  for (const careers_url of ['https://acme.example.com/careers', 'http://acme.sensehq.com/careers', undefined]) {
    const ctx = mockCtx([]);
    await assert.rejects(sensehq.fetch({ name: 'Acme', careers_url }, ctx), /sensehq/);
    assert.equal(ctx.calls.length, 0);
  }
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const ctx = mockCtx([1, 11, 21, 31].map(s => html(fullPage(s), 1_000_000)));
  await sensehq.fetch({ ...ENTRY, max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes exactly one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([html(fullPage(1), 900), html(fullPage(11), 900)], { maxPages: 1 });
  await sensehq.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(sensehq.fetch(ENTRY, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected, without the max_pages warning', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await sensehq.fetch(ENTRY, mockCtx([html(fullPage(1), 900), err]));
  assert.equal(jobs.length, 10);
  assert.equal(warn.mock.calls.some(c => /max_pages/.test(String(c.arguments[0]))), false);
});
