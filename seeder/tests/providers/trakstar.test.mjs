import test from 'node:test';
import assert from 'node:assert/strict';
import trakstar, { parseTrakstarListing, resolveOrigin } from '../../sources/providers/trakstar.mjs';

const card = (id, title, loc = 'Pune, Maharashtra, India') => `
<div class="js-card list-item list-item-clickable js-careers-page-job-list-item"
    data-href="/jobs/${id}/">
  <a href="/jobs/${id}/"><h3 class="rb-h3 js-job-list-opening-name cut-text" title="${title}">
      ${title}
  </h3>
  <div class="rb-text-6 js-job-list-opening-loc cut-text" title="${loc}">
    <span class="meta-job-location-city">${loc.split(',')[0]}</span>${loc.includes(',') ? `,
    <span class="meta-job-location-state">${loc.split(',')[1].trim()}</span>,
    <span class="meta-job-location-country">${loc.split(',')[2].trim()}</span>` : ''}
  </div></a>
</div>`;
const page = (cards, { next = null, total = cards.length } = {}) =>
  `<html><body>${cards.join('')}<script>x = { next_page_url: ${next ? `'/?p=2'` : 'null'} , total_results: '${total}' , };</script></body></html>`;
function mockCtx(replies, extra = {}) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); const r = replies.shift(); if (r instanceof Error) throw r; return r; }, ...extra };
}
const entry = { name: 'Acme', careers_url: 'https://acme.hire.trakstar.com/' };
const ORIGIN = 'https://acme.hire.trakstar.com';

test('id, detect and tenant resolution', () => {
  assert.equal(trakstar.id, 'trakstar');
  assert.equal(trakstar.detect(entry).url, `${ORIGIN}/`);
  assert.equal(resolveOrigin({ careers_url: 'https://exampleco101.hire.trakstar.com/jobs/x' }), 'https://exampleco101.hire.trakstar.com');
  for (const bad of [null, {}, { careers_url: 'http://acme.hire.trakstar.com/' }, { careers_url: 'https://acme.hire.trakstar.com.evil.example/' },
    { careers_url: 'https://evil.example/acme.hire.trakstar.com' }, { careers_url: 'https://acme.hire.trakstar.com:8443/' },
    { careers_url: 'https://hire.trakstar.com/' }, { careers_url: 'https://www.hire.trakstar.com/' }, { careers_url: 'not a url' }, { careers_url: 42 }]) {
    assert.equal(trakstar.detect(bad), null);
  }
});

test('parses cards, decodes entities, drops broken rows and duplicates', () => {
  const html = page([card('fk1', 'Backend &amp; Platform Engineer'), card('fk1', 'Duplicate'), card('fk2', 'Sales Lead', 'Bengaluru/Gurugram'),
    '<div class="js-careers-page-job-list-item" data-href="/jobs/../x/"><h3 class="js-job-list-opening-name">Bad id</h3></div>',
    '<div class="js-careers-page-job-list-item" data-href="/jobs/fk3/"></div>'], { total: 2 });
  const { jobs, total, hasNext, rows } = parseTrakstarListing(html, 'Acme', ORIGIN);
  assert.equal(total, 2);
  assert.equal(hasNext, false);
  assert.equal(rows, 5);
  assert.deepEqual(jobs[0], { title: 'Backend & Platform Engineer', url: `${ORIGIN}/jobs/fk1/`, company: 'Acme', location: 'Pune, Maharashtra, India' });
  assert.equal(jobs[1].title, 'Sales Lead');
  assert.equal(jobs[1].location, 'Bengaluru/Gurugram');
  assert.equal(jobs.length, 2);
});

test('empty board is [] ; a non-listing page throws', () => {
  assert.deepEqual(parseTrakstarListing('', 'Acme', ORIGIN).jobs, []);
  assert.deepEqual(parseTrakstarListing(page([], { total: 0 }), 'Acme', ORIGIN).jobs, []);
  assert.throws(() => parseTrakstarListing('<html>Access denied</html>', 'Acme', ORIGIN), /listing markup/);
});

test('fetch follows next_page_url with redirect:error; own ceiling stops a runaway source', async () => {
  const ctx = mockCtx([page([card('a1', 'One')], { next: true }), page([card('a2', 'Two')])]);
  assert.equal((await trakstar.fetch(entry, ctx)).length, 2);
  assert.equal(ctx.calls.length, 2);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.equal(ctx.calls[0].url, `${ORIGIN}/?limit=100`);
  assert.equal(ctx.calls[1].url, `${ORIGIN}/?limit=100&p=2`);

  const endless = mockCtx(Array.from({ length: 9 }, (_, i) => page([card(`b${i}`, `Job ${i}`)], { next: true })));
  await trakstar.fetch({ ...entry, max_pages: 3 }, endless);
  assert.equal(endless.calls.length, 3);

  const stuck = mockCtx(Array.from({ length: 9 }, () => page([card('c1', 'Same')], { next: true })));
  assert.equal((await trakstar.fetch(entry, stuck)).length, 1);
  assert.equal(stuck.calls.length, 2); // a page that adds nothing new ends the walk
});

test('probe makes one request and rejections propagate; a later failure keeps earlier pages', async () => {
  const probe = mockCtx([page([card('a1', 'One')], { next: true })], { maxPages: 1 });
  await trakstar.fetch(entry, probe);
  assert.equal(probe.calls.length, 1);
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(trakstar.fetch(entry, mockCtx([boom], { maxPages: 1 })), (e) => e === boom);
  assert.equal((await trakstar.fetch(entry, mockCtx([page([card('a1', 'One')], { next: true }), boom]))).length, 1);
});

test('refuses to fetch without a resolvable tenant, before any request', async () => {
  const ctx = mockCtx([]);
  await assert.rejects(trakstar.fetch({ name: 'Acme', careers_url: 'https://evil.example/x' }, ctx), /cannot derive/);
  assert.equal(ctx.calls.length, 0);
});
