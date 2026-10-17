import test from 'node:test';
import assert from 'node:assert/strict';
import sr, { resolveMaxPages, parseSmartRecruitersResponse } from '../../sources/providers/smartrecruiters.mjs';

const entry = { name: 'Dominos', careers_url: 'https://jobs.smartrecruiters.com/Dominos' };
const posting = i => ({ id: `${i}`, name: `Driver ${i}`, location: { fullLocation: 'Pune, India' } });
// A board of `total` postings, served 100 at a time.
const ctx = (total) => ({ calls: [], fetchJson(url) {
  this.calls.push(url);
  const offset = Number(new URL(url).searchParams.get('offset'));
  const limit = Number(new URL(url).searchParams.get('limit'));
  return { totalFound: total, content: Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, k) => posting(offset + k)) };
} });

test('max_pages: entry value wins, bad values fall back, absolute cap holds', () => {
  assert.equal(resolveMaxPages({}), 50);
  assert.equal(resolveMaxPages({ max_pages: 250 }), 250);
  assert.equal(resolveMaxPages({ max_pages: 99999 }), 1000);
  for (const bad of [0, -3, 2.5, '250', null, undefined]) {
    assert.equal(resolveMaxPages({ max_pages: bad }), 50);
  }
});

test('a big board is truncated at 5,000 by default and whole with max_pages', async () => {
  const c = ctx(12_050);
  assert.equal((await sr.fetch(entry, c)).length, 5000);      // the silent truncation
  assert.equal(c.calls.length, 50);

  const c2 = ctx(12_050);
  const jobs = await sr.fetch({ ...entry, max_pages: 200 }, c2);
  assert.equal(jobs.length, 12_050);
  assert.equal(c2.calls.length, 121);                         // last page is short, walk stops
  // no `ref` in this stub, so the url is synthesised from the company name
  assert.match(jobs[0].url, /^https:\/\/jobs\.smartrecruiters\.com\/dominos\/0-driver-0$/);
});

test("a probe's ctx.maxPages still costs one request", async () => {
  const c = ctx(12_050);
  c.maxPages = 1;
  assert.equal((await sr.fetch(entry, c)).length, 100);
  assert.equal(c.calls.length, 1);
});

test('parseSmartRecruitersResponse is unchanged by the paging fix', () => {
  const rows = parseSmartRecruitersResponse({ content: [posting(7)] }, 'Dominos');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].location, 'Pune, India');
});
