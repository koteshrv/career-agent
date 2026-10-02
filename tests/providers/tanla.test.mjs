import test from 'node:test';
import assert from 'node:assert/strict';
import tanla, { parseTanlaPage } from '../../sources/providers/tanla.mjs';

const card = (slug, { title = `Engineer ${slug}`, location = 'Springfield, IL US', href } = {}) => `
<div role="listitem" class="w-dyn-item"><div class="invisible-embed w-embed"><input type="hidden" class="jetboost-list-item" value="${slug}" /></div>
<div class="grid"><h3 id="w-node-x" class="text-weight-semibold">${title} </h3>
<div class="sub"><h5>Location</h5><p>${location}</p></div><div class="sub"><h5>Department</h5><p>Product &amp; Engineering</p></div>
<div class="btn"><a href="${href ?? `/job-info/${slug}`}" class="button w-button">Apply</a></div></div></div>`;
const page = (cards) => `<html><body><div role="list" class="jobs-list w-dyn-items">${cards.join('')}</div></body></html>`;
const mockCtx = (html, extra = {}) => { const calls = []; return { calls, sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); if (html instanceof Error) throw html; return html; }, ...extra }; };

test('id and explicit-only detect', () => {
  assert.equal(tanla.id, 'tanla');
  assert.equal(tanla.detect({ provider: 'tanla' }).url, 'https://www.tanla.com/careers/jobs-listing');
  assert.equal(tanla.detect({ careers_url: 'https://www.tanla.com/careers/jobs-listing' }), null);
});

test('parses cards; entities decoded; locations kept; off-site and non-job links dropped', () => {
  const jobs = parseTanlaPage(page([
    card('data-analyst', { title: 'Data &amp; AI Analyst – ExampleCo' }),
    card('x', { href: 'https://evil.example/job-info/x' }),
    card('y', { href: '/other/y' }),
    card('no-loc').replace(/<div class="sub"><h5>Location<\/h5>.*?<\/div>/, ''),
  ]), 'Acme');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], { title: 'Data & AI Analyst – ExampleCo', url: 'https://www.tanla.com/job-info/data-analyst', company: 'Acme', location: 'Springfield, IL US' });
  assert.equal(jobs[1].location, '');
});

test('empty page or empty collection is []; unrecognized markup throws', () => {
  assert.deepEqual(parseTanlaPage('', 'Acme'), []);
  assert.deepEqual(parseTanlaPage('<div class="w-dyn-list"><div class="w-dyn-empty">No items</div></div>', 'Acme'), []);
  assert.throws(() => parseTanlaPage('<html><body>maintenance</body></html>', 'Acme'), /markup not found/);
});

test('fetch makes one request with redirect:error and dedupes', async () => {
  const ctx = mockCtx(page([card('a'), card('a'), card('b')]));
  const jobs = await tanla.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(ctx.calls[0].url, 'https://www.tanla.com/careers/jobs-listing');
});

test('transport rejection propagates', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(tanla.fetch({ name: 'Acme' }, mockCtx(boom)), (e) => e === boom);
});
