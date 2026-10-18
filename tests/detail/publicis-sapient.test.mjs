import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ps, { parsePublicisJob } from '../../sources/detail/publicis-sapient.mjs';

const HTML = readFileSync(new URL('../fixtures/detail/publicissapient-job.html', import.meta.url), 'utf8');
const URL1 = 'https://careers.publicissapient.com/job-details/2026-173605-senior-manager-data-engineering-chicago';

test('matches only job-details pages', () => {
  assert.equal(ps.matches({ url: URL1 }), true);
  assert.equal(ps.matches({ url: 'https://careers.publicissapient.com/job-search' }), false);
});

test('parse: full JD from data-react-props, not the JSON-LD teaser', () => {
  const r = parsePublicisJob(HTML);
  assert.match(r.text, /^Senior Manager Data Engineering\n\nJob ID: 2026-173605/);
  assert.match(r.text, /Your Impact:/);
  assert.match(r.text, /Additional Information\n/);
  assert.ok(r.text.length > 3000);
  assert.doesNotMatch(r.text, /<|&#34;|enable\.\.\./);
});

test('parse: no props or an empty JD section -> null', () => {
  assert.equal(parsePublicisJob('<html></html>'), null);
  const empty = HTML.replace(/&#34;jobDescriptionSection&#34;: \{&#34;title&#34;: &#34;Job Description&#34;, &#34;body&#34;: &#34;/, '$&&#34;, &#34;x&#34;: &#34;');
  assert.notEqual(empty, HTML);
  assert.equal(parsePublicisJob(empty), null);
});

test('fetch: GETs the job page itself without following redirects', async () => {
  const calls = [];
  const ctx = { sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); return HTML; } };
  assert.match((await ps.fetch({ url: URL1 }, ctx)).text, /Senior Manager/);
  assert.equal(calls[0].url, URL1);
  assert.equal(calls[0].opts.redirect, 'error');
});
