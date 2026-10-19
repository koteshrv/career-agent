import test from 'node:test';
import assert from 'node:assert/strict';
import zinghr, { resolveClientKey, parseZinghrPage } from '../../sources/providers/zinghr.mjs';

const KEY = 'RTY55-856EF-SDF88';
const ENTRY = { name: 'Acme Hospitals', provider: 'zinghr', careers_url: `https://zingnext.zinghr.com/portal/embed/career-website?CareerClientKey=${KEY}` };
const WIDGET = `https://zingnext.zinghr.com/portal/embed/career-website?CareerClientKey=${KEY}`;

// Field names are the ones the widget's own bundle reads (requisitionId, jobTitle, location, startDate ...).
const row = (n, over = {}) => ({
  requisitionId: 9000 + n,
  jobTitle: ` Staff Nurse ${n} `,
  department: 'Nursing',
  location: 'Bengaluru, India',
  startDate: '2026-10-01T00:00:00',
  endDate: '2026-11-01T00:00:00',
  minExp: 1,
  maxExp: 3,
  ...over,
});
const page = (rows, totalCount = rows.length) => ({ code: 1, data: { careerJobPostings: rows, totalCount } });
const rowsN = (from, n) => Array.from({ length: n }, (_, i) => row(from + i));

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

test('id, detect and key parsing', () => {
  assert.equal(zinghr.id, 'zinghr');
  assert.equal(resolveClientKey(ENTRY), KEY);
  assert.equal(resolveClientKey({ careers_url: `https://portal.zinghr.com/Recruitment/PostToWebSite/PostToWebSiteInfo/${KEY}` }), KEY);
  assert.equal(resolveClientKey({ careers_url: 'https://www.acme.com/career', zinghr: { clientKey: KEY } }), KEY);
  assert.match(zinghr.detect(ENTRY).url, /careerClientKey=RTY55-856EF-SDF88&pageIndex=1/);
  for (const bad of [
    `http://zingnext.zinghr.com/portal/embed/career-website?CareerClientKey=${KEY}`, // not https
    `https://zingnext.zinghr.com.evil.example/portal/embed/career-website?CareerClientKey=${KEY}`, // untrusted host
    'https://zingnext.zinghr.com/portal/embed/career-website',                       // no key
    `https://www.acme.com/career?CareerClientKey=${KEY}`,                             // branded host: explicit key only
    'not a url', null, undefined, 7,
  ]) assert.equal(zinghr.detect({ careers_url: bad }), null, String(bad));
  assert.equal(resolveClientKey({ zinghr: { clientKey: 'x/../y' } }), null);
  assert.equal(zinghr.detect(null), null);
});

test('normalizes a posting; the URL is the widget plus the requisition id', () => {
  const { jobs, total, rows } = parseZinghrPage(page([row(1)]), 'Acme', KEY);
  assert.equal(total, 1);
  assert.equal(rows, 1);
  assert.deepEqual(jobs, [{
    title: 'Staff Nurse 1',
    url: `${WIDGET}#requisition/9001`,
    company: 'Acme',
    location: 'Bengaluru, India',
    postedAt: Date.parse('2026-10-01T00:00:00'),
  }]);
});

test('drops rows without a title or id; bad date and location degrade', () => {
  const { jobs, rows } = parseZinghrPage(page([
    row(1, { jobTitle: ' ' }),
    row(2, { requisitionId: null }),
    row(3, { requisitionId: '\uD800' }),
    null,
    row(4, { startDate: 'soon', location: null }),
  ]), 'Acme', KEY);
  assert.equal(rows, 5);
  assert.deepEqual(jobs.map(j => [j.title, j.location, j.postedAt]), [['Staff Nurse 4', '', undefined]]);
});

test('empty board ("No data found") is [], an undocumented shape throws', () => {
  for (const empty of [null, { code: 0, data: null, message: 'No data found' }, page([]), { code: 1, data: {} }]) {
    assert.deepEqual(parseZinghrPage(empty, 'Acme', KEY).jobs, []);
  }
  assert.throws(() => parseZinghrPage({ hello: 1 }, 'Acme', KEY), /hello/);
  assert.throws(() => parseZinghrPage([], 'Acme', KEY), /array/);
  assert.throws(() => parseZinghrPage({ code: 1, data: { careerJobPostings: 'x' } }, 'Acme', KEY), /array/);
});

test('fetch: single short page, redirect:error, key in the query', async () => {
  const ctx = mockCtx([page([row(1), row(2)])]);
  const jobs = await zinghr.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(new URL(ctx.calls[0].url).searchParams.get('careerClientKey'), KEY);
});

test('fetch: walks pages until the reported total, then stops', async () => {
  const ctx = mockCtx([page(rowsN(0, 50), 60), page(rowsN(50, 10), 60)]);
  const jobs = await zinghr.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 60);
  assert.deepEqual(ctx.calls.map(c => new URL(c.url).searchParams.get('pageIndex')), ['1', '2']);
});

test('fetch: a server that ignores pageIndex cannot loop forever', async () => {
  const same = () => page(rowsN(0, 50), 500);
  const ctx = mockCtx([same(), same(), same()]);
  const jobs = await zinghr.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 50);
  assert.equal(ctx.calls.length, 2); // page 2 brought nothing new
});

test('fetch: max_pages stops the walk and warns; a mid-walk failure keeps pages and does not warn that', async () => {
  const warnings = [];
  const orig = console.warn;
  console.warn = m => warnings.push(m);
  try {
    const capped = mockCtx([page(rowsN(0, 50), 500), page(rowsN(50, 50), 500), page(rowsN(100, 50), 500)]);
    const jobs = await zinghr.fetch({ ...ENTRY, max_pages: 2 }, capped);
    assert.equal(jobs.length, 100);
    assert.equal(capped.calls.length, 2);
    assert.match(warnings.at(-1), /raise max_pages/);

    warnings.length = 0;
    const err = Object.assign(new Error('boom'), { status: 400 });
    const broke = mockCtx([page(rowsN(0, 50), 500), err]);
    assert.equal((await zinghr.fetch(ENTRY, broke)).length, 50);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /stopped at page 2/);
    assert.doesNotMatch(warnings[0], /raise max_pages/);
  } finally { console.warn = orig; }
});

test('fetch: first-page failure throws; no key throws before any request', async () => {
  const err = Object.assign(new Error('boom'), { status: 400 });
  await assert.rejects(zinghr.fetch(ENTRY, mockCtx([err])), /boom/);
  const none = mockCtx([]);
  await assert.rejects(zinghr.fetch({ name: 'X', careers_url: 'https://evil.example/' }, none), /client key/);
  assert.equal(none.calls.length, 0);
});

test('probe: one request under ctx.maxPages 1; a rejection propagates unwrapped even on page 2', async () => {
  const ctx = mockCtx([page(rowsN(0, 50), 500), page(rowsN(50, 50), 500)], { maxPages: 1 });
  await zinghr.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400;
  await assert.rejects(zinghr.fetch(ENTRY, mockCtx([boom], { maxPages: 1 })), e => e === boom);
  await assert.rejects(zinghr.fetch(ENTRY, mockCtx([page(rowsN(0, 50), 500), boom], { maxPages: 2 })), e => e === boom);
});
