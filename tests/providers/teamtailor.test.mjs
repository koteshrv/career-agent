import test from 'node:test';
import assert from 'node:assert/strict';
import teamtailor, { parseTeamtailorFeed } from '../../sources/providers/teamtailor.mjs';

const FEED = `<?xml version="1.0"?><rss xmlns:tt="https://teamtailor.com/locations"><channel><title>Acme</title><description>Our jobs</description>
<item><title>Engineer &amp; Co</title><description>&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;</description><pubDate>Fri, 16 Oct 2026 08:48:40 +0300</pubDate>
<link>https://acme.teamtailor.com/jobs/1-eng</link><tt:locations><tt:location><tt:city>Rīga</tt:city><tt:country>Latvia</tt:country></tt:location></tt:locations></item>
<item><title>Remote Dev</title><link>https://careers.acme.com/jobs/2</link><remoteStatus>fully</remoteStatus></item>
<item><title>No link</title><link>http://insecure.example/3</link></item></channel></rss>`;

test('detect: tenant host only, branded host needs explicit provider', () => {
  assert.equal(teamtailor.detect({ careers_url: 'https://acme.teamtailor.com/jobs' }).url, 'https://acme.teamtailor.com/jobs.rss');
  assert.equal(teamtailor.detect({ careers_url: 'https://careers.acme.com' }), null);
});

test('parses items with inline description, location, postedAt; skips non-https', () => {
  const jobs = parseTeamtailorFeed(FEED, 'Acme');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Engineer & Co', company: 'Acme', location: 'Rīga, Latvia', url: 'https://acme.teamtailor.com/jobs/1-eng',
    postedAt: Date.parse('2026-10-16T08:48:40+03:00'), description: 'Hello & welcome',
  });
  assert.equal(jobs[1].location, 'Remote');
  assert.equal(jobs[1].description, undefined);
  assert.deepEqual(parseTeamtailorFeed(null), []);
});

test('fetch pages with ?offset while a response is full (100 items)', async () => {
  const item = (i) => `<item><title>J${i}</title><link>https://acme.teamtailor.com/jobs/${i}</link></item>`;
  const feed = (from, n) => `<rss><channel>${Array.from({ length: n }, (_, k) => item(from + k)).join('')}</channel></rss>`;
  const urls = [];
  const ctx = { fetchText: async (u) => { urls.push(u); return u.endsWith('offset=100') ? feed(100, 29) : feed(0, 100); } };
  const jobs = await teamtailor.fetch({ name: 'Acme', careers_url: 'https://acme.teamtailor.com' }, ctx);
  assert.equal(jobs.length, 129);
  assert.deepEqual(urls, ['https://acme.teamtailor.com/jobs.rss', 'https://acme.teamtailor.com/jobs.rss?offset=100']);
});

test('fetch: explicit provider may use a branded host; redirect:error', async () => {
  const calls = [];
  const ctx = { fetchText: async (u, o) => { calls.push([u, o]); return FEED; } };
  await teamtailor.fetch({ name: 'Acme', provider: 'teamtailor', careers_url: 'https://careers.acme.com/jobs' }, ctx);
  assert.deepEqual(calls[0], ['https://careers.acme.com/jobs.rss', { redirect: 'error' }]);
  await assert.rejects(() => teamtailor.fetch({ name: 'Acme', careers_url: 'https://careers.acme.com' }, ctx), /cannot derive/);
});
