import test from 'node:test';
import assert from 'node:assert/strict';
import mcf, { parseConfig, cleanUrl, normalizeJob } from '../../sources/providers/mycareersfuture.mjs';

const URL1 = 'https://www.mycareersfuture.gov.sg/job/information-technology/dev-acme-abc123';
const rec = (n, over = {}) => ({
  title: `Dev ${n}`, metadata: { jobPostId: `MCF-${n}`, jobDetailsUrl: URL1 + n, newPostingDate: '2026-10-16' },
  postedCompany: { name: 'ACME PTE. LTD.' }, address: { districts: [{ location: 'Central' }, { location: 'CBD' }] }, ...over,
});
const mockCtx = (resultsByCall) => {
  const calls = [];
  return { calls, fetchJson: async (url, opts) => { calls.push({ url, opts }); return { results: resultsByCall[calls.length - 1] ?? [] }; } };
};

test('hiringCompany beats postedCompany (agency posts on behalf)', () => {
  const j = normalizeJob(rec(1, { hiringCompany: { name: 'REAL CO' }, postedCompany: { name: 'AGENCY' } }));
  assert.equal(j.company, 'REAL CO');
  assert.equal(normalizeJob(rec(2)).company, 'ACME PTE. LTD.');
});

test('normalizeJob maps location, postedAt, and drops unusable rows', () => {
  const j = normalizeJob(rec(3));
  assert.equal(j.location, 'Central, CBD');
  assert.equal(j.postedAt, Date.parse('2026-10-16'));
  assert.equal(j.url, URL1 + '3');
  assert.equal(normalizeJob(rec(4, { title: '' })), null);
  assert.equal(normalizeJob({ title: 'x', metadata: {} }), null);
  assert.equal(normalizeJob(rec(5, { metadata: { jobPostId: 'a', jobDetailsUrl: 'https://evil.example/job/1' } })), null);
});

test('cleanUrl is host-locked', () => {
  assert.equal(cleanUrl(URL1), URL1);
  for (const bad of ['http://www.mycareersfuture.gov.sg/job/1', 'https://www.mycareersfuture.gov.sg:8443/job/1', 'https://u:p@www.mycareersfuture.gov.sg/job/1', 'https://evil.example/', '', null]) assert.equal(cleanUrl(bad), '');
});

test('parseConfig dedupes keywords and clamps size / max_pages', () => {
  const c = parseConfig({ mycareersfuture: { keywords: ['a', ' a ', 'b', '', 3], size: 9999 }, max_pages: 999 });
  assert.deepEqual(c.keywords, ['a', 'b']);
  assert.equal(c.size, 100);
  assert.equal(c.maxPages, 20);
});

test('fetch: one POST per keyword, dedupes across keywords, redirect:error', async () => {
  const ctx = mockCtx([[rec(1), rec(2)], [rec(2), rec(3)]]);
  const jobs = await mcf.fetch({ name: 'MCF', mycareersfuture: { keywords: ['x', 'y'], size: 100 } }, ctx);
  assert.deepEqual(jobs.map((j) => j.title), ['Dev 1', 'Dev 2', 'Dev 3']);
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.calls[0].opts.method, 'POST');
  assert.equal(JSON.parse(ctx.calls[0].opts.body).search, 'x');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('detect is explicit-only', () => {
  assert.ok(mcf.detect({ provider: 'mycareersfuture' }));
  assert.equal(mcf.detect({ careers_url: 'https://www.mycareersfuture.gov.sg/' }), null);
});
