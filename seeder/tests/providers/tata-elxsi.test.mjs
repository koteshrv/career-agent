import test from 'node:test';
import assert from 'node:assert/strict';
import elxsi, { parseTataElxsiPage } from '../../sources/providers/tata-elxsi.mjs';

const card = (slug, { title = `Engineer ${slug}`, location = 'Springfield', date = '15 Sep 2026', href } = {}) => `
<div class="jjbcdeo1 botm1">
   <div class="jjbcdeo11">
      <h5>RFH/00001</h5>
      <h3>${title}</h3>
      <p>                           ${location}                   |
                           4  - 5 years |
                  B.E, B.Tech
                  | ${title}
               </p>
   </div>
   <div class="jjbcdeo12">
      <p>${date}</p>
            <a href="${href ?? `https://www.tataelxsi.com/careers/job-openings/${slug}`}" class="jknmre">Know More</a>
         </div>
</div>`;
const page = (cards) => `<html><body><div class="jjbcdeo" id="job_listing">${cards.join('')}</div></body></html>`;
const fullPage = (n) => page(Array.from({ length: 8 }, (_, i) => card(`p${n}-job-${i}`)));

// Mock transport: records every call, replies from a queue, never waits.
function mockCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

test('id and explicit-only detect', () => {
  assert.equal(elxsi.id, 'tata-elxsi');
  assert.ok(elxsi.detect({ provider: 'tata-elxsi' })?.url);
  assert.equal(elxsi.detect({ careers_url: 'https://www.tataelxsi.com/careers/job-openings' }), null);
  assert.equal(elxsi.detect(null), null);
});

test('normalizes a card: decoded title and location, UTC date, posting URL', () => {
  const jobs = parseTataElxsiPage(page([card('rf-engineer', {
    title: 'RF &amp; Antenna Engineer',
    location: 'Ruritania                             / North &amp; South',
  })]), 'Acme');
  assert.deepEqual(jobs, [{
    title: 'RF & Antenna Engineer',
    url: 'https://www.tataelxsi.com/careers/job-openings/rf-engineer',
    company: 'Acme',
    location: 'Ruritania / North & South',
    postedAt: Date.UTC(2026, 8, 15),
  }]);
});

test('drops cards without a title or with a foreign link; a bad date is omitted', () => {
  const jobs = parseTataElxsiPage(page([
    card('a', { title: '  ' }),
    card('b', { href: 'https://evil.example/careers/job-openings/b' }),
    card('c', { href: 'https://www.tataelxsi.com/contact' }),
    card('d', { date: 'soon' }),
  ]), 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://www.tataelxsi.com/careers/job-openings/d');
  assert.equal(jobs[0].postedAt, undefined);
});

test('empty body or an empty list is []; unrecognised markup throws', () => {
  assert.deepEqual(parseTataElxsiPage('', 'Acme'), []);
  assert.deepEqual(parseTataElxsiPage(null, 'Acme'), []);
  assert.deepEqual(parseTataElxsiPage(page([]), 'Acme'), []);
  assert.throws(() => parseTataElxsiPage('<html><body>Access denied</body></html>', 'Acme'), /tata-elxsi: listing markup not found/);
});

test('fetch walks ?page=N from 1 until a page with no cards, redirect:error on every request', async () => {
  const ctx = mockCtx([fullPage(1), page([card('last')]), page([])]);
  const jobs = await elxsi.fetch({ name: 'Acme', provider: 'tata-elxsi' }, ctx);
  assert.equal(jobs.length, 9);
  assert.deepEqual(ctx.calls.map(c => new URL(c.url).searchParams.get('page')), ['1', '2', '3']);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('a repeated last page ends the walk without duplicates', async () => {
  const ctx = mockCtx([fullPage(1), fullPage(1), fullPage(1)]);
  const jobs = await elxsi.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 8);
  assert.equal(ctx.calls.length, 2);
});

test('own page ceiling stops the walk however many pages the source serves', async () => {
  const ctx = mockCtx([fullPage(1), fullPage(2), fullPage(3), fullPage(4)]);
  await elxsi.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes exactly one request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx([fullPage(1), fullPage(2)], { maxPages: 1 });
  await elxsi.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(elxsi.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await elxsi.fetch({ name: 'Acme' }, mockCtx([fullPage(1), err]));
  assert.equal(jobs.length, 8);
});
