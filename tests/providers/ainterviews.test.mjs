import test from 'node:test';
import assert from 'node:assert/strict';
import ainterviews, { parseAinterviewsResponse } from '../../sources/providers/ainterviews.mjs';

const ENTRY = { name: 'Acme', careers_url: 'https://ainterviews.com/job_board/acme_hq/' };
const API = 'https://ainterviews.com/api/job_board/acme_hq/jobs/';

const row = (id, over = {}) => ({
  id,
  title: `Engineer ${id}`,
  description: '<div><strong>Build &amp; ship</strong> widgets</div>',
  location: 'Springfield',
  posted_date: '2026-01-02T03:04:05.000000+00:00',
  link: null,
  apply_url: `/job_board/acme_hq/job/${id}/`,
  ...over,
});

function mockCtx(replies) {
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
  };
}

test('id and detect: ainterviews.com board URL or explicit provider + board', () => {
  assert.equal(ainterviews.id, 'ainterviews');
  assert.deepEqual(ainterviews.detect(ENTRY), { url: API });
  assert.deepEqual(ainterviews.detect({ careers_url: 'https://www.ainterviews.com/job_board/acme_hq' }), { url: API });
  assert.deepEqual(
    ainterviews.detect({ provider: 'ainterviews', careers_url: 'https://careers.acme.example', ainterviews: { board: 'acme_hq' } }),
    { url: API },
  );
  for (const entry of [
    null,
    {},
    { careers_url: 42 },
    { careers_url: 'not a url' },
    { careers_url: 'http://ainterviews.com/job_board/acme_hq/' },
    { careers_url: 'https://ainterviews.com.evil.example/job_board/acme_hq/' },
    { careers_url: 'https://ainterviews.com/pricing' },
    { careers_url: 'https://ainterviews.com/job_board/a%2F..%2Fb/' },
    { careers_url: 'https://careers.acme.example', ainterviews: { board: 'acme_hq' } }, // branded domain, not explicit
    { provider: 'ainterviews', ainterviews: { board: '../admin' } },
  ]) assert.equal(ainterviews.detect(entry), null);
});

test('normalizes the board response', () => {
  assert.deepEqual(parseAinterviewsResponse({ jobs: [row(24)], filters: {} }, 'Acme', 'acme_hq'), [{
    title: 'Engineer 24',
    url: 'https://ainterviews.com/job_board/acme_hq/job/24/',
    company: 'Acme',
    location: 'Springfield',
    postedAt: Date.parse('2026-01-02T03:04:05.000Z'),
    description: 'Build & ship widgets',
  }]);
});

test('drops rows without a title or id, keeps the rest; bad date is omitted', () => {
  const jobs = parseAinterviewsResponse({ jobs: [
    row(1, { title: '  ' }),
    row(null),
    row('\uD800'),
    null,
    row(3, { posted_date: 'not a date', description: null, location: null }),
  ] }, 'Acme', 'acme_hq');
  assert.deepEqual(jobs, [{
    title: 'Engineer 3', url: 'https://ainterviews.com/job_board/acme_hq/job/3/', company: 'Acme', location: '', postedAt: undefined,
  }]);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  for (const body of [null, {}, { jobs: null }, { jobs: [] }]) {
    assert.deepEqual(parseAinterviewsResponse(body, 'Acme', 'acme_hq'), []);
  }
  assert.throws(() => parseAinterviewsResponse({ somethingElse: 1 }, 'Acme', 'acme_hq'), /somethingElse/);
});

test('fetch makes one request to the board API with redirect:error', async () => {
  const ctx = mockCtx([{ jobs: [row(1), row(2)] }]);
  const jobs = await ainterviews.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, API);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('an entry with no resolvable board throws before any request', async () => {
  const ctx = mockCtx([]);
  await assert.rejects(ainterviews.fetch({ name: 'Acme', careers_url: 'https://evil.example/job_board/acme_hq/' }, ctx), /ainterviews\.board/);
  assert.equal(ctx.calls.length, 0);
});
