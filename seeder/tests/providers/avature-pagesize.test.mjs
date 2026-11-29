import test from 'node:test';
import assert from 'node:assert/strict';
import avature, { parseTotal } from '../../sources/providers/avature.mjs';

const article = (id) => `<article class="article article--result"><a class="link" href="https://x.example/careers/JobDetail/S/${id}">Job ${id}</a></article>`;
// A tenant that serves `size` rows per page of a `board`-row list, with an optional results banner.
function tenant(board, size, banner = '') {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (u) => {
      calls.push(u);
      const off = Number(new URL(u).searchParams.get('jobOffset'));
      const rows = Array.from({ length: Math.max(0, Math.min(size, board - off)) }, (_, i) => article(off + i + 1));
      return `<html>${banner}${rows.join('')}</html>`;
    },
  };
}
const ENTRY = { name: 'Macq', api: 'https://x.example/careers/SearchJobs' };

test('parseTotal reads the stated total, not an open-ended 999+', () => {
  assert.equal(parseTotal('<div aria-label="339 results">'), 339);
  assert.equal(parseTotal('of 1,567\n results'), 1567);
  assert.equal(parseTotal('of 999+ results'), null);
  assert.equal(parseTotal('<html></html>'), null);
});

test('a 9-per-page board of 567 (Macquarie) is walked by 9, not 6, past the old 300-job cap', async () => {
  const ctx = tenant(567, 9, '<span aria-label="567 results">');
  const jobs = await avature.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 567);
  assert.equal(jobs.total_reported, 567);
  assert.equal(jobs.truncated, false);
  assert.equal(ctx.calls.length, 64); // 63 full pages + the short end
  assert.ok(ctx.calls[1].endsWith('jobOffset=9'));
});

test('an open-ended "999+" board (Tesco, 10 per page) is walked to its end, not 50 pages', async () => {
  const ctx = tenant(1130, 10, 'of 999+ results');
  const jobs = await avature.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 1130);
  assert.equal(jobs.total_reported, null);
  assert.equal(jobs.truncated, false);
});

test('an explicit max_pages still caps the walk and flags truncated', async () => {
  const jobs = await avature.fetch({ ...ENTRY, max_pages: 5 }, tenant(1130, 10, 'of 999+ results'));
  assert.equal(jobs.length, 50);
  assert.equal(jobs.truncated, true);
});
