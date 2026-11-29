import test from 'node:test';
import assert from 'node:assert/strict';
import wwr, { parseWwrFeed } from '../../sources/providers/weworkremotely.mjs';

const XML = `<rss><channel>
<item><title>Acme Corp: Staff Engineer</title><region>Anywhere in the World</region><category>Programming</category>
<description>&lt;p&gt;Build &amp;amp; ship&lt;/p&gt;</description><pubDate>Fri, 16 Oct 2026 10:00:00 +0000</pubDate>
<link>https://weworkremotely.com/remote-jobs/acme-corp-staff-engineer</link></item>
<item><title>No company title</title><link>https://weworkremotely.com/remote-jobs/x</link></item>
<item><title>Evil: Role</title><link>https://evil.example/remote-jobs/x</link></item>
</channel></rss>`;

test('real employer from "Company: Role"; url stays on weworkremotely.com; description inline', () => {
  const jobs = parseWwrFeed(XML, 'WWR');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Acme Corp');
  assert.equal(jobs[0].title, 'Staff Engineer');
  assert.equal(jobs[0].url, 'https://weworkremotely.com/remote-jobs/acme-corp-staff-engineer');
  assert.equal(jobs[0].description, '<p>Build &amp; ship</p>'); // kept as HTML for the Python renderer
  assert.equal(jobs[1].company, 'WWR');
  assert.equal(jobs[1].description, undefined);
});

test('fetch pins the feed host and refuses redirects', async () => {
  const calls = [];
  const ctx = { fetchText: async (u, o) => { calls.push([u, o]); return XML; } };
  const jobs = await wwr.fetch({ provider: 'weworkremotely' }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(calls[0][0], 'https://weworkremotely.com/remote-jobs.rss');
  assert.equal(calls[0][1].redirect, 'error');
});
