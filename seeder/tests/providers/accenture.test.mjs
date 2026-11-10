import test from 'node:test';
import assert from 'node:assert/strict';
import accenture from '../../sources/providers/accenture.mjs';

const row = (id) => ({
  title: `Engineer ${id}`,
  jobDetailUrl: `https://www.accenture.com/{0}/careers/jobdetails?id=${id}`,
  country: 'India',
  location: ['Pune'],
  updateDate: '2026-01-02T03:04:05.000Z',
});
const page = (start, n) => ({ data: Array.from({ length: n }, (_, i) => row(start + i)) });

// Replies keyed by startIndex, so concurrent requests can arrive in any order.
function mockCtx(reply, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      const start = Number(opts.body.get('startIndex'));
      calls.push({ start, opts });
      const r = reply(start);
      if (r instanceof Error) throw r;
      return r;
    },
    ...extra,
  };
}
const entry = { name: 'Acme', provider: 'accenture', accenture: { siteLang: 'in-en' } };

test('walks past 10,000 until a short page, with city + country locations', async () => {
  // 10,250 rows: totalHits would say 10,000, the list really ends on a short page.
  const ctx = mockCtx((start) => page(start, Math.max(0, Math.min(100, 10_250 - start))));
  const jobs = await accenture.fetch({ ...entry, max_pages: 400 }, ctx);
  assert.equal(jobs.length, 10_250);
  assert.equal(jobs[0].location, 'Pune, India');
  assert.equal(jobs[0].url, 'https://www.accenture.com/in-en/careers/jobdetails?id=0');
  assert.ok(ctx.calls.length <= 105); // 103 pages, plus at most one batch of overshoot
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('own page ceiling stops the walk when the source never ends', async () => {
  const ctx = mockCtx((start) => page(start, 100));
  const jobs = await accenture.fetch({ ...entry, max_pages: 6 }, ctx);
  assert.equal(jobs.length, 600);
  assert.equal(ctx.calls.length, 6);
});

test('a failure on a later page keeps the pages before it', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  const ctx = mockCtx((start) => (start === 400 ? boom : page(start, 100)));
  const jobs = await accenture.fetch({ ...entry, max_pages: 50 }, ctx);
  assert.equal(jobs.length, 400);
});

test('probe: ctx.maxPages 1 makes one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx((start) => page(start, 100), { maxPages: 1 });
  await accenture.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget'), { status: 400 });
  await assert.rejects(accenture.fetch(entry, mockCtx(() => boom, { maxPages: 1 })), (e) => e === boom);
});

test('empty board returns []', async () => {
  assert.deepEqual(await accenture.fetch(entry, mockCtx(() => ({ data: [] }))), []);
});

test('a row carries its full JD inline (uncapped plain text); rows without one get none', async () => {
  const long = '<b>Project Role : </b>Engineer<br>' + '<p>Duties and requirements.</p>'.repeat(200);
  const ctx = mockCtx(() => ({ data: [{ ...row(1), jobDescription: long }, row(2)] }));
  const [a, b] = await accenture.fetch({ ...entry, max_pages: 1 }, ctx);
  assert.match(a.description, /^Project Role : Engineer\nDuties and requirements\./);
  assert.ok(a.description.length > 4000);
  assert.equal('description' in b, false);
});

test('a page error mid-walk keeps the jobs but flags the board truncated', async () => {
  const ctx = mockCtx((start) => (start >= 300 ? new Error('HTTP 429') : page(start, 100)));
  const jobs = await accenture.fetch({ ...entry, max_pages: 400 }, ctx);
  assert.equal(jobs.length, 300);
  assert.equal(jobs.truncated, true);
});
