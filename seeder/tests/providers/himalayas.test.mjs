import test from 'node:test';
import assert from 'node:assert/strict';
import himalayas, { parseHimalayasResponse } from '../../sources/providers/himalayas.mjs';

const item = (slug, over = {}) => ({
  title: `Role ${slug}`, companyName: 'Acme', locationRestrictions: ['India', 'UAE'],
  description: '<p>Do <b>things</b></p>', excerpt: 'short', pubDate: 1792172900,
  applicationLink: `https://himalayas.app/companies/acme/jobs/${slug}`, ...over,
});

test('maps employer, applicationLink as url, inline description, epoch seconds', () => {
  const [j, ...rest] = parseHimalayasResponse({ jobs: [item('a'), item('b', { applicationLink: 'https://evil.example/x', guid: '' }), null] });
  assert.equal(j.company, 'Acme');
  assert.equal(j.url, 'https://himalayas.app/companies/acme/jobs/a');
  assert.equal(j.location, 'India, UAE');
  assert.equal(j.description, '<p>Do <b>things</b></p>'); // kept as HTML: the Python side renders it with structure
  assert.equal(j.postedAt, 1792172900000);
  assert.equal(rest.length, 0);
});

test('fetch follows nextCursor up to max_pages and stops when absent', async () => {
  const urls = [];
  const pages = [{ jobs: [item('a')], nextCursor: 'c 1' }, { jobs: [item('b')], nextCursor: 'c2' }, { jobs: [item('c')] }];
  const ctx = { sleep: async () => {}, fetchJson: async (u, o) => { assert.equal(o.redirect, 'error'); urls.push(u); return pages[urls.length - 1]; } };
  assert.equal((await himalayas.fetch({ provider: 'himalayas' }, ctx)).length, 3);
  assert.equal(urls[0], 'https://himalayas.app/jobs/api?limit=50');
  assert.equal(urls[1], 'https://himalayas.app/jobs/api?limit=50&cursor=c%201');
  urls.length = 0;
  assert.equal((await himalayas.fetch({ provider: 'himalayas', max_pages: 1 }, ctx)).length, 1);
  assert.equal(urls.length, 1);
});

test('fetch backs off on 429 (honouring Retry-After) and then succeeds', async () => {
  const sleeps = [];
  let n = 0;
  const ctx = {
    sleep: async (ms) => { sleeps.push(ms); },
    fetchJson: async () => {
      if (++n < 3) throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: n === 1 ? '7' : null });
      return { jobs: [item('a')] };
    },
  };
  assert.equal((await himalayas.fetch({ provider: 'himalayas' }, ctx)).length, 1);
  assert.equal(n, 3);
  assert.equal(sleeps[0], 7000);          // Retry-After
  assert.ok(sleeps[1] >= 4000);           // exponential: 2 s * 2
});
