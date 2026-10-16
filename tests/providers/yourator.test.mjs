import test from 'node:test';
import assert from 'node:assert/strict';
import yourator, { resolveYouratorUrl, normalizeYouratorJob } from '../../sources/providers/yourator.mjs';

const row = (id, over = {}) => ({ id, name: `Job ${id}`, path: `/companies/awoo/jobs/${id}`, location: '臺北市', company: { brand: 'awoo' }, thirdPartyUrl: null, ...over });
const mockCtx = (pages) => {
  const calls = [];
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return pages[calls.length - 1]; } };
};

test('url prefers the employer ATS link (utm stripped), falls back to the board page', () => {
  assert.equal(resolveYouratorUrl(row(1, { thirdPartyUrl: 'https://jobs.lever.co/x/1?utm_source=yourator&id=9' })), 'https://jobs.lever.co/x/1?id=9');
  assert.equal(resolveYouratorUrl(row(2, { thirdPartyUrl: 'http://insecure.example/' })), 'https://www.yourator.co/companies/awoo/jobs/2');
  assert.equal(resolveYouratorUrl(row(3)), 'https://www.yourator.co/companies/awoo/jobs/3');
  assert.equal(resolveYouratorUrl(row(4, { path: '//evil.example/x' })), '');
});

test('company is the real brand, not the board name', () => {
  assert.equal(normalizeYouratorJob(row(1), 'Yourator').company, 'awoo');
  assert.equal(normalizeYouratorJob(row(1, { company: null }), 'Fallback').company, 'Fallback');
  assert.equal(normalizeYouratorJob(row(1, { name: ' ' })), null);
});

test('fetch walks pages until hasMore is false', async () => {
  const ctx = mockCtx([
    { payload: { hasMore: true, jobs: [row(1), row(2)] } },
    { payload: { hasMore: false, jobs: [row(3)] } },
  ]);
  const jobs = await yourator.fetch({ name: 'Yourator' }, ctx);
  assert.equal(jobs.length, 3);
  assert.deepEqual(ctx.calls.map((c) => c.url), ['https://www.yourator.co/api/v4/jobs?page=1', 'https://www.yourator.co/api/v4/jobs?page=2']);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('fetch fails loud on an unexpected shape', async () => {
  await assert.rejects(yourator.fetch({ name: 'Y' }, mockCtx([{ nope: 1 }])), /unexpected API response/);
});
