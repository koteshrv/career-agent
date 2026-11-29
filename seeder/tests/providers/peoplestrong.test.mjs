import test from 'node:test';
import assert from 'node:assert/strict';
import peoplestrong, { parsePeopleStrongResponse, resolveOrigin } from '../../sources/providers/peoplestrong.mjs';

const ORIGIN = 'https://acme.peoplestrong.com';
const row = (code, over = {}) => ({
  jobTitle: `Manager ${code}`, jobCode: code, jobPostedDate: '2026-01-02',
  locationHierarchy: 'Pune', locationHierarchyComplete: 'India>MAHARASHTRA>West>Pune>Pune>Tier 1', ...over,
});
const page = (start, n, total) => ({ totalRecords: total, response: Array.from({ length: n }, (_, i) => row(`JR${start + i}`)) });
// Replies keyed by offset, so concurrent requests can arrive in any order.
function mockCtx(reply, extra = {}) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    calls.push({ url, opts, offset });
    const r = reply(offset);
    if (r instanceof Error) throw r;
    return r;
  }, ...extra };
}
const entry = { name: 'Acme', careers_url: `${ORIGIN}/home` };

test('id, detect and tenant allowlist', () => {
  assert.equal(peoplestrong.id, 'peoplestrong');
  assert.equal(peoplestrong.detect(entry).url, `${ORIGIN}/home`);
  assert.equal(resolveOrigin({ careers_url: 'https://ACME.peoplestrong.com/x' }), ORIGIN);
  for (const bad of [null, {}, { careers_url: 'http://acme.peoplestrong.com' }, { careers_url: 'https://acme.peoplestrong.com.evil.example/' }, { careers_url: 'https://www.peoplestrong.com/' }, { careers_url: 'https://acme.peoplestrong.com:444/' }, { careers_url: 'nope' }, { careers_url: 5 }]) {
    assert.equal(peoplestrong.detect(bad), null);
  }
});

test('normalizes a row; drops rows without a title or code', () => {
  const { jobs, total } = parsePeopleStrongResponse({ totalRecords: 4, response: [row('JR1'), row('JR2', { jobTitle: ' ' }), row('', {}), row('\uD800'), row('JR3', { jobPostedDate: 'bad', locationHierarchyComplete: null })] }, 'Acme', ORIGIN);
  assert.equal(total, 4);
  assert.deepEqual(jobs[0], { title: 'Manager JR1', url: `${ORIGIN}/job/detail/JR1`, company: 'Acme', location: 'Pune, MAHARASHTRA, India', postedAt: Date.parse('2026-01-02') });
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].location, 'Pune');
  assert.equal(jobs[1].postedAt, undefined);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parsePeopleStrongResponse(null, 'Acme', ORIGIN).jobs, []);
  assert.deepEqual(parsePeopleStrongResponse({ response: null, totalRecords: 0 }, 'Acme', ORIGIN).jobs, []);
  assert.throws(() => parsePeopleStrongResponse({ error: 'x' }, 'Acme', ORIGIN), /error/);
});

test('fetch walks to totalRecords with POST + redirect:error on every request', async () => {
  const ctx = mockCtx((offset) => page(offset, Math.max(0, Math.min(100, 950 - offset)), 950));
  const jobs = await peoplestrong.fetch(entry, ctx);
  assert.equal(jobs.length, 950);
  assert.equal(ctx.calls.length, 10);
  for (const c of ctx.calls) { assert.equal(c.opts.redirect, 'error'); assert.equal(c.opts.method, 'POST'); }
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const ctx = mockCtx((offset) => page(offset, 100, 1_000_000));
  await peoplestrong.fetch({ ...entry, max_pages: 5 }, ctx);
  assert.equal(ctx.calls.length, 5);
});

test('probe makes one request and rejections propagate; a later failure keeps earlier pages', async () => {
  const probe = mockCtx((offset) => page(offset, 100, 5000), { maxPages: 1 });
  await peoplestrong.fetch(entry, probe);
  assert.equal(probe.calls.length, 1);
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(peoplestrong.fetch(entry, mockCtx(() => boom, { maxPages: 1 })), (e) => e === boom);
  const jobs = await peoplestrong.fetch(entry, mockCtx((offset) => (offset === 297 ? boom : page(offset, 100, 5000))));
  assert.ok(jobs.length >= 100 && jobs.length < 5000);
});

test('refuses to fetch for a host that is not a PeopleStrong tenant', async () => {
  const ctx = mockCtx(() => page(0, 1, 1));
  await assert.rejects(peoplestrong.fetch({ name: 'Acme', careers_url: 'https://evil.example/home' }, ctx), /cannot derive/);
  assert.equal(ctx.calls.length, 0);
});

test('reports the source total; a complete walk is not truncated', async () => {
  const ctx = mockCtx((offset) => page(offset, Math.max(0, Math.min(99, 250 - offset)), 250));
  const jobs = await peoplestrong.fetch(entry, ctx);
  assert.equal(jobs.length, 250);
  assert.equal(jobs.total_reported, 250);
  assert.equal(jobs.truncated, false);
});

test('a tenant with no postings (KFin: totalRecords 0, response null) is an empty, complete board', async () => {
  const ctx = mockCtx(() => ({ totalRecords: 0, response: null }));
  const jobs = await peoplestrong.fetch(entry, ctx);
  assert.equal(jobs.length, 0);
  assert.equal(jobs.total_reported, 0);
  assert.equal(jobs.truncated, false);
});

test('a failed page and the max_pages ceiling both flag the listing truncated', async () => {
  const failing = mockCtx((offset) => (offset >= 198 ? new Error('HTTP 502') : page(offset, 99, 600)));
  const partial = await peoplestrong.fetch(entry, failing);
  assert.equal(partial.length, 198);
  assert.equal(partial.total_reported, 600);
  assert.equal(partial.truncated, true);

  const capped = await peoplestrong.fetch({ ...entry, max_pages: 2 }, mockCtx((offset) => page(offset, 99, 600)));
  assert.equal(capped.truncated, true);
});
