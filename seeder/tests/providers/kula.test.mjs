import test from 'node:test';
import assert from 'node:assert/strict';
import kula, { parseKulaResponse, resolveAccount } from '../../sources/providers/kula.mjs';

const row = (id, over = {}) => ({
  id, title: `Backend Engineer ${id}`, listed: true, is_confidential: false, launch_at: '2026-01-02T03:04:05.000Z',
  ats_job: { job_description: '<p>Build &amp; ship</p>', offices: [{ location: 'Pune, Maharashtra, India' }] },
  ...over,
});
const page = (rows, pages = 1) => ({ data: rows, meta: { pages } });
function mockCtx(replies, extra = {}) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); const r = replies.shift(); if (r instanceof Error) throw r; return r; }, ...extra };
}
const entry = { name: 'Acme', careers_url: 'https://careers.kula.ai/acme' };

test('id, detect and account resolution', () => {
  assert.equal(kula.id, 'kula');
  assert.equal(kula.detect(entry).url, 'https://careers.kula.ai/acme');
  assert.equal(resolveAccount({ provider: 'kula', kula: { account: 'exampleco' } }), 'exampleco');
  for (const bad of [null, {}, { careers_url: 'http://careers.kula.ai/acme' }, { careers_url: 'https://evil.example/acme' }, { careers_url: 'not a url' }, { careers_url: 42 }, { careers_url: 'https://careers.kula.ai/' }]) {
    assert.equal(kula.detect(bad), null);
  }
});

test('normalizes a row; drops unlisted, confidential and broken rows', () => {
  const { jobs } = parseKulaResponse(page([row(7), row(8, { listed: false }), row(9, { is_confidential: true }), row(10, { title: ' ' }), row('\uD800'), null]), 'Acme', 'acme');
  assert.deepEqual(jobs, [{
    title: 'Backend Engineer 7', url: 'https://careers.kula.ai/acme/7-backend-engineer-7', company: 'Acme',
    location: 'Pune, Maharashtra, India', postedAt: Date.parse('2026-01-02T03:04:05.000Z'), description: 'Build & ship',
  }]);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseKulaResponse(null, 'Acme', 'acme').jobs, []);
  assert.deepEqual(parseKulaResponse({ data: null }, 'Acme', 'acme').jobs, []);
  assert.throws(() => parseKulaResponse({ error: 'x' }, 'Acme', 'acme'), /error/);
});

test('fetch follows meta.pages with redirect:error; own ceiling stops a runaway source', async () => {
  const ctx = mockCtx([page([row(1)], 2), page([row(2)], 2)]);
  assert.equal((await kula.fetch(entry, ctx)).length, 2);
  assert.equal(ctx.calls.length, 2);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.match(ctx.calls[1].url, /accountName=acme&page=2/);

  const endless = mockCtx(Array.from({ length: 9 }, (_, i) => page([row(100 + i)], 1_000_000)));
  await kula.fetch({ ...entry, max_pages: 3 }, endless);
  assert.equal(endless.calls.length, 3);
});

test('probe makes one request and rejections propagate; a later failure keeps earlier pages', async () => {
  const probe = mockCtx([page([row(1)], 5)], { maxPages: 1 });
  await kula.fetch(entry, probe);
  assert.equal(probe.calls.length, 1);
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(kula.fetch(entry, mockCtx([boom], { maxPages: 1 })), (e) => e === boom);
  assert.equal((await kula.fetch(entry, mockCtx([page([row(1)], 3), boom]))).length, 1);
});

test('refuses to fetch without a resolvable account', async () => {
  const ctx = mockCtx([]);
  await assert.rejects(kula.fetch({ name: 'Acme', careers_url: 'https://evil.example/x' }, ctx), /cannot derive/);
  assert.equal(ctx.calls.length, 0);
});
