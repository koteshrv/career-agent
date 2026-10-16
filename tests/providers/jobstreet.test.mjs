import test from 'node:test';
import assert from 'node:assert/strict';
import jobstreet, { parseJobstreetItem } from '../../sources/providers/jobstreet.mjs';

const item = (id, over = {}) => ({
  id: String(id), title: `Engineer ${id}`, advertiser: { description: 'Acme Pte Ltd' }, companyName: 'Acme',
  locations: [{ label: 'Central Region', countryCode: 'SG' }], listingDate: '2026-10-16T08:46:03Z', ...over,
});
const mockCtx = (pages) => {
  const calls = [];
  return { calls, fetchJson: async (url, opts) => { calls.push({ url, opts }); return { data: pages[calls.length - 1] ?? [] }; } };
};

test('url uses /job/<id> on sg/my/ph and /id/job/<id> on the Indonesian host', () => {
  assert.equal(parseJobstreetItem(item(7), 'https://sg.jobstreet.com', '').url, 'https://sg.jobstreet.com/job/7');
  assert.equal(parseJobstreetItem(item(7), 'https://ph.jobstreet.com', '').url, 'https://ph.jobstreet.com/job/7');
  assert.equal(parseJobstreetItem(item(7), 'https://id.jobstreet.com', '').url, 'https://id.jobstreet.com/id/job/7');
});

test('company is the real advertiser, not the board entry name', () => {
  const j = parseJobstreetItem(item(1), 'https://sg.jobstreet.com', 'Jobstreet Singapore');
  assert.equal(j.company, 'Acme Pte Ltd');
  assert.equal(j.location, 'Central Region');
  assert.equal(j.postedAt, Date.parse('2026-10-16T08:46:03Z'));
  assert.equal(parseJobstreetItem(item(2, { advertiser: undefined, companyName: undefined }), 'https://sg.jobstreet.com', 'Fallback').company, 'Fallback');
});

test('drops rows without id or title', () => {
  assert.equal(parseJobstreetItem(item(1, { title: ' ' }), 'https://sg.jobstreet.com', ''), null);
  assert.equal(parseJobstreetItem(item('', {}), 'https://sg.jobstreet.com', ''), null);
  assert.equal(parseJobstreetItem(null, 'https://sg.jobstreet.com', ''), null);
});

test('fetch: pages until a short page; sends siteKey/keywords/pageSize; redirect:error', async () => {
  const ctx = mockCtx([[item(1), item(2)], [item(3)]]);
  const jobs = await jobstreet.fetch({ name: 'JS SG', api: 'https://sg.jobstreet.com/api/jobsearch/v5/search', siteKey: 'SG-Main', searchKeywords: 'software engineer', pageSize: 2 }, ctx);
  assert.equal(jobs.length, 3);
  assert.equal(ctx.calls.length, 2);
  const u = new URL(ctx.calls[0].url);
  assert.equal(u.origin, 'https://sg.jobstreet.com');
  assert.equal(u.searchParams.get('siteKey'), 'SG-Main');
  assert.equal(u.searchParams.get('keywords'), 'software engineer');
  assert.equal(u.searchParams.get('pageSize'), '2');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('fetch: rejects non-jobstreet hosts before any request; ph is allowed', async () => {
  const ctx = mockCtx([]);
  await assert.rejects(jobstreet.fetch({ api: 'https://evil.example/api/jobsearch/v5/search' }, ctx), /untrusted hostname/);
  await assert.rejects(jobstreet.fetch({ api: 'http://sg.jobstreet.com/x' }, ctx), /HTTPS/);
  assert.equal(ctx.calls.length, 0);
  await jobstreet.fetch({ api: 'https://ph.jobstreet.com/api/jobsearch/v5/search' }, mockCtx([]));
});
