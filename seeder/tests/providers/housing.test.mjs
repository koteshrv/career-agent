import test from 'node:test';
import assert from 'node:assert/strict';
import housing, { parseHousingJobs, parseListingLocations } from '../../sources/providers/housing.mjs';

const restRow = (id, over = {}) => ({
  id,
  date_gmt: '2026-06-09T12:58:29',
  link: `https://careers.housing.com/job/acme-role-${id}/`,
  title: { rendered: `Account Manager ${id} &amp; Lead` },
  content: { rendered: '<p>Join <b>Acme</b> Realty.</p>' },
  ...over,
});
const li = (id, city) => `<li class="post-${id} job_listing type-job_listing status-publish hentry">
  <a href="x"><div class="company"><ul class="custom-meta"><li>${city}</li><li>3 - 5</li><li class="date"><time>Posted</time></li></ul></div></a></li>`;
const listing = (...rows) => ({ found_jobs: true, max_num_pages: 1, html: rows.join('\n') });

test('id and explicit-only detect', () => {
  assert.equal(housing.id, 'housing');
  assert.ok(housing.detect({ provider: 'housing' })?.url);
  assert.equal(housing.detect({ careers_url: 'https://careers.housing.com/join-us/' }), null);
  assert.equal(housing.detect(null), null);
});

test('listing HTML: city is the first custom-meta item, keyed by post id; comments ignored', () => {
  const m = parseListingLocations(`<!-- <li class="post-9 job_listing"> --> ${li(1, 'Navi &amp; Mumbai')}${li(2, ' Noida ')}`);
  assert.deepEqual([...m], [['1', 'Navi & Mumbai'], ['2', 'Noida']]);
  assert.equal(parseListingLocations(null).size, 0);
});

test('joins REST rows with listing locations; description as text; UTC date', () => {
  const [job] = parseHousingJobs([restRow(1)], new Map([['1', 'Noida']]), 'Acme');
  assert.deepEqual(job, {
    title: 'Account Manager 1 & Lead',
    url: 'https://careers.housing.com/job/acme-role-1/',
    company: 'Acme',
    location: 'Noida',
    postedAt: Date.parse('2026-06-09T12:58:29Z'),
    description: 'Join Acme Realty.',
  });
});

test('only jobs the public listing shows; drops bad rows, duplicates and foreign links', () => {
  const locs = new Map([['1', 'Noida'], ['2', ''], ['3', 'Pune'], ['4', 'Pune'], ['5', 'Pune']]);
  const jobs = parseHousingJobs([
    restRow(1),
    restRow(1),
    restRow(2),                                                  // empty city is kept
    restRow(9),                                                  // not in listing
    restRow(3, { title: { rendered: ' ' } }),
    restRow(4, { link: 'https://evil.example/job/x/' }),
    restRow(5, { link: 'nope', date_gmt: 'bad', date: undefined, content: null }),
    null,
  ], locs, 'Acme');
  assert.deepEqual(jobs.map(j => j.url.split('-').pop()), ['1/', '2/']);
  assert.equal(jobs[1].location, '');
});

test('bad date is omitted; empty board is []; wrong shape throws', () => {
  const [job] = parseHousingJobs([restRow(1, { date_gmt: 'x', date: 'y' })], new Map([['1', 'A']]), 'Acme');
  assert.equal(job.postedAt, undefined);
  assert.deepEqual(parseHousingJobs(null, new Map(), 'Acme'), []);
  assert.deepEqual(parseHousingJobs([], new Map(), 'Acme'), []);
  assert.throws(() => parseHousingJobs({ code: 'rest_no_route' }, new Map(), 'Acme'), /code/);
});

function mockCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

test('fetch: exactly two list requests (REST + listing), redirect:error, joined result', async () => {
  const ctx = mockCtx([[restRow(1), restRow(2)], listing(li(1, 'Noida'), li(2, 'Pune'))]);
  const jobs = await housing.fetch({ name: 'Acme', provider: 'housing' }, ctx);
  assert.deepEqual(jobs.map(j => j.location), ['Noida', 'Pune']);
  assert.equal(ctx.calls.length, 2);
  assert.match(ctx.calls[0].url, /wp-json\/wp\/v2\/job-listings\?per_page=100&page=1$/);
  assert.equal(ctx.calls[1].opts.method, 'POST');
  assert.match(ctx.calls[1].opts.body, /per_page=100&page=1/);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('fetch: a full page asks for the next one; a 400 past the end stops cleanly', async () => {
  const full = Array.from({ length: 100 }, (_, i) => restRow(i + 1));
  const rows = Array.from({ length: 100 }, (_, i) => li(i + 1, 'Noida'));
  const past = Object.assign(new Error('HTTP 400'), { status: 400 });
  const ctx = mockCtx([full, listing(...rows), past]);
  const jobs = await housing.fetch({ name: 'Acme' }, ctx);
  assert.equal(jobs.length, 100);
  assert.equal(ctx.calls.length, 3);
});

test('own page ceiling stops the walk even when every page is full', async () => {
  const mk = n => Array.from({ length: 100 }, (_, i) => restRow(n * 100 + i));
  const rows = n => listing(...Array.from({ length: 100 }, (_, i) => li(n * 100 + i, 'Noida')));
  const replies = [];
  for (let n = 0; n < 12; n++) replies.push(mk(n), rows(n));
  const ctx = mockCtx(replies);
  await housing.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 20); // 10 pages x 2 requests
});

test('probe: ctx.maxPages 1 makes one page and a first-page rejection propagates', async () => {
  const ctx = mockCtx([[restRow(1)], listing(li(1, 'Noida'))], { maxPages: 1 });
  await housing.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 2);
  const boom = Object.assign(new Error('HTTP 400'), { status: 400 });
  await assert.rejects(housing.fetch({ name: 'Acme' }, mockCtx([boom])), e => e === boom);
});

test('rows without any listing markup is a loud error, not a silent empty board', async () => {
  const ctx = mockCtx([[restRow(1)], { found_jobs: false, html: '' }]);
  await assert.rejects(housing.fetch({ name: 'Acme' }, ctx), /listing HTML/);
});
