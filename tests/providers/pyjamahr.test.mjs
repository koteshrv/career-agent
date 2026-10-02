import test from 'node:test';
import assert from 'node:assert/strict';
import pyjamahr, { parsePyjamaHrResponse, resolveCompanyUuid } from '../../sources/providers/pyjamahr.mjs';

const row = (id, over = {}) => ({ id, slug: `job-${id}`, title: `Backend Engineer ${id}`, location: 'Pune, Maharashtra, India', country: 'India', published_internally: false, ...over });
const page = (rows, next = null) => ({ count: 99, next, results: rows });
function mockCtx(replies, extra = {}) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); const r = replies.shift(); if (r instanceof Error) throw r; return r; }, ...extra };
}
const entry = { name: 'Acme Co', provider: 'pyjamahr', pyjamahr: { company_uuid: 'AB12CD34EF' } };
const more = 'https://api.pyjamahr.com/api/career/jobs/?page=2';

test('id, detect and tenant resolution', () => {
  assert.equal(pyjamahr.id, 'pyjamahr');
  assert.equal(resolveCompanyUuid(entry), 'AB12CD34EF');
  assert.equal(pyjamahr.detect({ careers_url: 'https://app.pyjamahr.com/careers?company=Acme&company_uuid=AB12CD34EF' }).url, 'https://app.pyjamahr.com/careers?company_uuid=AB12CD34EF');
  for (const bad of [null, {}, { careers_url: 'http://app.pyjamahr.com/careers?company_uuid=AB12CD34EF' }, { careers_url: 'https://evil.example/careers?company_uuid=AB12CD34EF' }, { careers_url: 'https://app.pyjamahr.com/careers' }, { pyjamahr: { company_uuid: 'a/../b' } }, { careers_url: 42 }]) {
    assert.equal(pyjamahr.detect(bad), null);
  }
});

test('normalizes a row; drops internal and broken rows; no description or date', () => {
  const { jobs, rows, hasNext } = parsePyjamaHrResponse(page([row(7), row(8, { published_internally: true }), row(9, { title: ' ' }), row('\uD800'), row(10, { location: '' }), null], more), 'Acme Co', 'AB12CD34EF');
  assert.equal(rows, 6);
  assert.equal(hasNext, true);
  assert.deepEqual(jobs, [
    { title: 'Backend Engineer 7', url: 'https://app.pyjamahr.com/careers?company=Acme%20Co&job_id=7&company_uuid=AB12CD34EF', company: 'Acme Co', location: 'Pune, Maharashtra, India' },
    { title: 'Backend Engineer 10', url: 'https://app.pyjamahr.com/careers?company=Acme%20Co&job_id=10&company_uuid=AB12CD34EF', company: 'Acme Co', location: 'India' },
  ]);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parsePyjamaHrResponse(null, 'Acme', 'x').jobs, []);
  assert.deepEqual(parsePyjamaHrResponse(page([]), 'Acme', 'x').jobs, []);
  assert.throws(() => parsePyjamaHrResponse({ detail: 'nope' }, 'Acme', 'x'), /detail/);
});

test('fetch pages until next is null, redirect:error; own ceiling stops a runaway source', async () => {
  const ctx = mockCtx([page([row(1)], more), page([row(2)])]);
  assert.equal((await pyjamahr.fetch(entry, ctx)).length, 2);
  assert.equal(ctx.calls.length, 2);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.match(ctx.calls[1].url, /company_uuid=AB12CD34EF&page=2/);

  const endless = mockCtx(Array.from({ length: 9 }, (_, i) => page([row(100 + i)], more)));
  await pyjamahr.fetch({ ...entry, max_pages: 3 }, endless);
  assert.equal(endless.calls.length, 3);
});

test('probe makes one request and rejections propagate; a later failure keeps earlier pages', async () => {
  const probe = mockCtx([page([row(1)], more)], { maxPages: 1 });
  await pyjamahr.fetch(entry, probe);
  assert.equal(probe.calls.length, 1);
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(pyjamahr.fetch(entry, mockCtx([boom], { maxPages: 1 })), (e) => e === boom);
  assert.equal((await pyjamahr.fetch(entry, mockCtx([page([row(1)], more), boom]))).length, 1);
});

test('refuses to fetch without a resolvable tenant', async () => {
  const ctx = mockCtx([]);
  await assert.rejects(pyjamahr.fetch({ name: 'Acme', careers_url: 'https://evil.example/x' }, ctx), /cannot derive/);
  assert.equal(ctx.calls.length, 0);
});
