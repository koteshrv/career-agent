import test from 'node:test';
import assert from 'node:assert/strict';
import tcs, { tcsPostedAt } from '../../sources/providers/tcs.mjs';

const csrf = () => new Response('{}', { status: 401, headers: [['set-cookie', 'XSRF-TOKEN=abc; Path=/'], ['X-NEXT-XSRF-TOKEN', 'tok']] });
const row = (id, over = {}) => ({ id, title: `T${id}`, location: 'Pune', postedDate: '2026-10-09 00:00:00', ...over });
const ctx = (pages) => ({ sleep: async () => {}, fetchJson: async () => pages.shift() });
const pg = (content, totalPages, totalElements) => ({ payload: { content, totalPages, totalElements } });

test('postedAt parses space-separated UTC and ISO, else undefined', () => {
  assert.equal(tcsPostedAt({ postedDate: '2026-10-09 00:00:00' }), Date.parse('2026-10-09T00:00:00Z'));
  assert.equal(tcsPostedAt({ createdDate: '2026-10-09T05:00:00+05:30' }), Date.parse('2026-10-09T05:00:00+05:30'));
  assert.equal(tcsPostedAt({ postedDate: 'garbage' }), undefined);
  assert.equal(tcsPostedAt({}), undefined);
});

test('stopping before totalPages is flagged truncated, with total and postedAt', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => csrf());
  const jobs = await tcs.fetch({ name: 'TCS', keywords: [''], max_pages: 1 }, ctx([pg([row(1), row(2)], 3, 120)]));
  assert.equal(jobs.length, 2);
  assert.equal(jobs.truncated, true);
  assert.equal(jobs.total_reported, 120);
  assert.equal(jobs[0].postedAt, Date.parse('2026-10-09T00:00:00Z'));
});

test('full pagination is not truncated; empty mid-page is', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => csrf());
  const ok = await tcs.fetch({ name: 'TCS', keywords: [''] }, ctx([pg([row(1)], 2, 2), pg([row(2)], 2, 2)]));
  assert.equal(ok.truncated, false);
  const bad = await tcs.fetch({ name: 'TCS', keywords: [''] }, ctx([pg([row(1)], 2, 2), pg([], 2, 2)]));
  assert.equal(bad.truncated, true);
});
