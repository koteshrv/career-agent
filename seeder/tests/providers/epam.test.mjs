import test from 'node:test';
import assert from 'node:assert/strict';
import epam, { parseEpamResponse } from '../../sources/providers/epam.mjs';

const item = (id, over = {}) => ({
  uid: `blt${id}`,
  name: `Engineer ${id}`,
  seo: { url: `/en/vacancy/engineer-${id}-blt${id}_en` },
  city: [{ name: 'Pune', country: { name: 'India' } }],
  country: [{ name: 'India' }],
  vacancy_type: 'Hybrid',
  created_at: '2026-01-02T03:04:05.000Z',
  description: '<p>Build things at <strong>Acme</strong> &amp; ExampleCo</p>',
  contact_email: 'recruiter@example.com',
  ...over,
});
const page = (jobs, total, facets = {}) => ({ data: { total, jobs, facets }, meta: {} });
const fullPage = (start = 0) => Array.from({ length: 50 }, (_, i) => item(start + i));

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
  assert.equal(epam.id, 'epam');
  assert.ok(epam.detect({ provider: 'epam' })?.url);
  assert.equal(epam.detect({ careers_url: 'https://careers.epam.com/en/jobs' }), null);
  assert.equal(epam.detect(null), null);
});

test('normalizes a row: seo.url, city + country, plain-text description, no recruiter fields', () => {
  const { jobs, total } = parseEpamResponse(page([item(101)], 1), 'Acme');
  assert.equal(total, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 101',
    url: 'https://careers.epam.com/en/vacancy/engineer-101-blt101_en',
    company: 'Acme',
    location: 'Pune, India',
    postedAt: Date.parse('2026-01-02T03:04:05.000Z'),
    description: 'Build things at Acme & ExampleCo',
  }]);
});

test('remote rows without a city fall back to their countries', () => {
  const { jobs } = parseEpamResponse(page([
    item(1, { city: null, country: [{ name: 'Mexico' }, { name: 'Brazil' }], vacancy_type: 'Remote' }),
    item(2, { city: null, country: null, vacancy_type: 'Remote' }),
  ], 2), 'Acme');
  assert.deepEqual(jobs.map(j => j.location), ['Mexico | Brazil (Remote)', 'Remote']);
});

test('drops rows without a title or usable path, hidden/expired rows; bad date is omitted', () => {
  const { jobs, rows } = parseEpamResponse(page([
    item(1, { name: '  ' }),
    item(2, { seo: null }),
    item(3, { seo: { url: '//evil.example/x' } }),
    item(4, { seo: { url: '/en/vacancy/\uD800' } }),
    item(5, { is_hidden: true }),
    item(6, { is_expired: true }),
    item(7, { created_at: 'not a date', description: null }),
  ], 7), 'Acme');
  assert.equal(rows, 7);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://careers.epam.com/en/vacancy/engineer-7-blt7_en');
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal('description' in jobs[0], false);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseEpamResponse(null, 'Acme').jobs, []);
  assert.deepEqual(parseEpamResponse({}, 'Acme').jobs, []);
  assert.deepEqual(parseEpamResponse({ data: { jobs: null } }, 'Acme').jobs, []);
  assert.deepEqual(parseEpamResponse(page([], 0), 'Acme').jobs, []);
  assert.throws(() => parseEpamResponse({ somethingElse: 1 }, 'Acme'), /somethingElse/);
});

test('fetch walks the offset to total with redirect:error on every request', async () => {
  const ctx = mockCtx([page(fullPage(), 52), page([item(500), item(501)], 52)]);
  const jobs = await epam.fetch({ name: 'Acme', provider: 'epam' }, ctx);
  assert.equal(jobs.length, 52);
  assert.equal(ctx.calls.length, 2);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.match(ctx.calls[0].url, /^https:\/\/careers\.epam\.com\/api\/jobs\/v2\/search\/careers-i18n\?from=0&/);
  assert.match(ctx.calls[1].url, /\?from=50&/);
  assert.doesNotMatch(ctx.calls[0].url, /facets=/);
});

test('offset advances by rows returned, so a smaller server page does not end the walk', async () => {
  const ctx = mockCtx([page(fullPage().slice(0, 20), 30), page(fullPage(100).slice(0, 10), 30)]);
  const jobs = await epam.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 30);
  assert.match(ctx.calls[1].url, /\?from=20&/);
});

test('epam.country resolves the name to the site facet id before the walk', async () => {
  const facets = { country: [{ key: 'Mexico', id: '111' }, { key: 'India', id: '222' }] };
  const ctx = mockCtx([page([item(9)], 5000, facets), page([item(1)], 1)]);
  const jobs = await epam.fetch({ name: 'Acme', epam: { country: 'india' } }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(ctx.calls.length, 2);
  assert.match(ctx.calls[0].url, /size=1&/);
  assert.match(ctx.calls[1].url, /&facets=country%3D222$/);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');

  const unknown = mockCtx([page([], 0, facets)]);
  await assert.rejects(epam.fetch({ name: 'Acme', epam: { country: 'Atlantis' } }, unknown), /Atlantis/);
  assert.equal(unknown.calls.length, 1);
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const ctx = mockCtx([page(fullPage(0), 1e6), page(fullPage(50), 1e6), page(fullPage(100), 1e6), page(fullPage(150), 1e6)]);
  await epam.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes exactly one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([page(fullPage(), 900), page(fullPage(50), 900)], { maxPages: 1 });
  await epam.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(epam.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await epam.fetch({ name: 'Acme' }, mockCtx([page(fullPage(), 900), err]));
  assert.equal(jobs.length, 50);
});
