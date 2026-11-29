import test from 'node:test';
import assert from 'node:assert/strict';
import manatal, { parseManatalPage, resolveOrg } from '../../sources/providers/manatal.mjs';

const API = 'https://api.manatal.com/open/v3/career-page/acme/jobs/';
const row = (hash, over = {}) => ({
  id: 1000, hash, position_name: `Teacher ${hash}`, description: '<p>Teach &amp; learn</p>',
  location_display: 'Al Ain, Abu Dhabi, United Arab Emirates', city: 'Al Ain', state: 'Abu Dhabi', country: 'UAE', ...over,
});
const drf = (results, next = null) => ({ count: 999, next, previous: null, results });
function mockCtx(pages) {
  const calls = [];
  let i = 0;
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); const p = pages[Math.min(i++, pages.length - 1)]; if (p instanceof Error) throw p; return p; } };
}
const entry = { name: 'Acme', careers_url: 'https://www.careers-page.com/acme' };

test('id, detect and org allowlist', () => {
  assert.equal(manatal.id, 'manatal');
  assert.equal(manatal.detect(entry).url, 'https://www.careers-page.com/acme');
  assert.equal(resolveOrg({ careers_url: 'https://acme.careers-page.com/' }), 'acme');
  assert.equal(resolveOrg({ careers_url: 'https://careers-page.com/Acme/job/XYZ' }), 'acme');
  for (const bad of [null, {}, { careers_url: 'http://www.careers-page.com/acme' }, { careers_url: 'https://www.careers-page.com/' }, { careers_url: 'https://careers-page.com.evil.example/acme' }, { careers_url: 'https://www.careers-page.com/%2e%2e' }, { careers_url: 'nope' }, { careers_url: 7 }]) {
    assert.equal(manatal.detect(bad), null);
  }
});

test('normalizes rows; drops broken ones', () => {
  const { jobs } = parseManatalPage(drf([row('AAA111'), row('', {}), row('BBB222', { position_name: '' }), row('\uD800'), null, row('CCC333', { location_display: '', description: '' })]), 'Acme', 'acme');
  assert.deepEqual(jobs[0], {
    title: 'Teacher AAA111', url: 'https://www.careers-page.com/acme/job/AAA111', company: 'Acme',
    location: 'Al Ain, Abu Dhabi, United Arab Emirates', description: 'Teach & learn',
  });
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].location, 'Al Ain, Abu Dhabi, UAE');
  assert.equal(jobs[1].description, undefined);
});

test('empty body is an empty board; a non-DRF shape throws', () => {
  assert.deepEqual(parseManatalPage(null, 'Acme', 'acme').jobs, []);
  assert.deepEqual(parseManatalPage(drf([]), 'Acme', 'acme').jobs, []);
  assert.throws(() => parseManatalPage({ detail: 'x' }, 'Acme', 'acme'), /detail/);
  assert.throws(() => parseManatalPage('nope', 'Acme', 'acme'), /string/);
});

test('fetch: paginates on our own host, dedupes, stops on no-next; redirect:error everywhere', async () => {
  const ctx = mockCtx([drf([row('AAA111')], 'https://core.api.manatal.com/x?page=2'), drf([row('AAA111'), row('BBB222')])]);
  const jobs = await manatal.fetch(entry, ctx);
  assert.equal(jobs.length, 2);
  assert.deepEqual(ctx.calls.map((c) => c.url), [`${API}?page_size=100&page=1`, `${API}?page_size=100&page=2`]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const endless = drf([row('AAA111')], 'https://core.api.manatal.com/x?page=next');
  const ctx = mockCtx([endless]);
  await manatal.fetch({ ...entry, max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages caps at one request and a rejection propagates unwrapped', async () => {
  const ctx = mockCtx([drf([row('AAA111')], 'https://core.api.manatal.com/x?page=2')]);
  await manatal.fetch(entry, { ...ctx, maxPages: 1 });
  assert.equal(ctx.calls.length, 1);

  const boom = Object.assign(new Error('HTTP 503'), { status: 503 });
  const failing = mockCtx([boom]);
  await assert.rejects(manatal.fetch(entry, { ...failing, maxPages: 1 }), (e) => e === boom);
});

test('a mid-walk failure keeps the pages so far; page-1 failure and bad config are loud', async () => {
  const boom = Object.assign(new Error('HTTP 500'), { status: 500 });
  const ctx = mockCtx([drf([row('AAA111')], 'next'), boom]);
  const jobs = await manatal.fetch(entry, ctx);
  assert.equal(jobs.length, 1);

  await assert.rejects(manatal.fetch(entry, mockCtx([boom])), (e) => e === boom);
  const bad = mockCtx([]);
  await assert.rejects(manatal.fetch({ name: 'Acme', careers_url: 'https://evil.example/acme' }, bad), /cannot derive/);
  assert.equal(bad.calls.length, 0);
});
