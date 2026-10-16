import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import itviec, { parseListingPage, buildListUrl, parsePostedAt, assertParsedSomething } from '../../sources/providers/itviec.mjs';

// Two real cards trimmed from https://itviec.com/it-jobs (2026-10-17).
const HTML = readFileSync(new URL('../fixtures/itviec-listing.html', import.meta.url), 'utf8');

test('parses cards: title, absolute url, REAL employer, location', () => {
  const jobs = parseListingPage(HTML);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].title, 'Database Expert (Oracle, MongoDB, SQL)');
  assert.equal(jobs[1].company, 'ELCA');
  assert.equal(jobs[1].location, 'Ho Chi Minh');
  assert.match(jobs[1].url, /^https:\/\/itviec\.com\/it-jobs\/database-expert/);
});

test('buildListUrl: keyword and city path segments, ?page= for page > 1', () => {
  assert.equal(buildListUrl({}, 1), 'https://itviec.com/it-jobs');
  assert.equal(buildListUrl({ searchKeywords: 'Java Dev', searchLocation: 'Hanoi' }, 2), 'https://itviec.com/it-jobs/java-dev/ha-noi?page=2');
});

test('parsePostedAt handles English/Vietnamese labels, undefined otherwise', () => {
  assert.equal(parsePostedAt('Posted 2 days ago', 1_000_000_000), 1_000_000_000 - 2 * 86_400_000);
  assert.equal(parsePostedAt('Đăng 3 giờ trước', 1_000_000_000), 1_000_000_000 - 3 * 3_600_000);
  assert.equal(parsePostedAt('whenever'), undefined);
});

test('a listing page whose cards parse to nothing throws instead of looking empty', () => {
  assert.throws(() => assertParsedSomething('<a href="/it-jobs/some-role-acme-1234">x</a>', 'u'));
  assert.doesNotThrow(() => assertParsedSomething('<html>no results</html>', 'u'));
});

test('fetch: sends redirect:error and stops on an empty page', async () => {
  const calls = [];
  const ctx = { sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); return calls.length === 1 ? HTML : '<html></html>'; } };
  const jobs = await itviec.fetch({ name: 'ITviec', max_pages: 3 }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(calls[0].opts.redirect, 'error');
});
