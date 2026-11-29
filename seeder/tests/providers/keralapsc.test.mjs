import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import keralapsc, { parseKeralaPscNotices } from '../../sources/providers/keralapsc.mjs';

const HTML = readFileSync(new URL('../fixtures/keralapsc-notifications.html', import.meta.url), 'utf8');
const SOURCE = readFileSync(new URL('../../sources/providers/keralapsc.mjs', import.meta.url), 'utf8');
const LIST_URL = 'https://www.keralapsc.gov.in/notifications';
const EMPTY_PAGE = '<html><body><table class="cols-3"><thead><tr><th>Title</th></tr></thead><tbody></tbody></table></body></html>';

// Page 0 is the fixture; any ?page=N request gets an empty listing unless a test overrides it.
function mockCtx(pages = {}, opts = {}) {
  const calls = [];
  return {
    calls,
    maxPages: 0,
    sleep: async (ms) => {
      calls.sleeps = [...(calls.sleeps || []), ms];
    },
    fetchText: async (url, fetchOpts) => {
      calls.push({ url, fetchOpts });
      const key = url.includes('?page=') ? url.split('?page=')[1] : '0';
      return pages[key] ?? (key === '0' ? HTML : EMPTY_PAGE);
    },
    ...opts,
  };
}

test('keralapsc: id and detect', () => {
  assert.equal(keralapsc.id, 'keralapsc');
  assert.ok(keralapsc.detect({ provider: 'keralapsc' })?.url);
  assert.ok(keralapsc.detect({ provider: 'keralapsc-notices' })?.url);
  assert.ok(keralapsc.detect({ careers_url: LIST_URL })?.url);
  assert.ok(keralapsc.detect({ url: 'https://keralapsc.gov.in/' })?.url);
  assert.equal(keralapsc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(keralapsc.detect(null), null);
});

test('keralapsc: parse reads gazette rows with category range, last date and notice link', () => {
  const notices = parseKeralaPscNotices(HTML);
  assert.equal(notices.length, 20);

  const [g1, g2, g3] = notices;
  assert.equal(g1.title, 'EXTRA ORDINARY GAZETTE DATE 16/11/2026');
  assert.equal(g1.categories, '175/2026 to 192/2026');
  assert.equal(g1.noticeUrl, 'https://www.keralapsc.gov.in/extra-ordinary-gazette-date-16112026');
  assert.equal(g1.postedAt, Date.UTC(2026, 10, 16));
  assert.equal(g1.closingAt, Date.UTC(2026, 11, 16)); // 16-12-2026

  assert.equal(g2.categories, '162/2026 to 173/2026');
  assert.equal(g2.closingAt, Date.UTC(2026, 11, 2));

  assert.equal(g3.closingAt, Date.UTC(2026, 10, 4));
  assert.equal(g3.noticeUrl, 'https://www.keralapsc.gov.in/extra-ordinary-gazette-date-30092026');
});

test('keralapsc: parse handles single-number category ranges and empty input', () => {
  const notices = parseKeralaPscNotices(HTML);
  const single = notices.find((n) => n.title.includes('06/08/2025'));
  assert.equal(single.categories, '265/2025');
  assert.deepEqual(parseKeralaPscNotices(''), []);
  assert.deepEqual(parseKeralaPscNotices('<html>no table</html>'), []);
});

test('keralapsc: fetch returns open gazettes as IN jobs, one per gazette', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 18) });

  const ctx = mockCtx();
  const jobs = await keralapsc.fetch({ max_notices: 10 }, ctx);

  assert.equal(jobs.length, 2);
  assert.ok(ctx.calls.every((c) => c.fetchOpts.redirect === 'error'));

  const [j1, j2] = jobs;
  assert.equal(j1.company, 'Kerala Public Service Commission (KPSC)');
  assert.equal(j1.location, 'Thiruvananthapuram, Kerala, India');
  assert.equal(j1.country_code, 'IN');
  assert.equal(j1.title, 'EXTRA ORDINARY GAZETTE DATE 16/11/2026 (Cat. Nos. 175/2026 to 192/2026)');
  assert.equal(j1.url, 'https://www.keralapsc.gov.in/extra-ordinary-gazette-date-16112026');
  assert.equal(j1.closingAt, Date.UTC(2026, 11, 16));
  assert.ok(j1.description.includes('Last Date to Apply: 16 Dec 2026'));
  assert.ok(j1.description.includes('Official Notification: https://www.keralapsc.gov.in/extra-ordinary-gazette-date-16112026'));
  assert.equal(j2.closingAt, Date.UTC(2026, 11, 2));
});

test('keralapsc: gazettes past their last date expire', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 20) });
  const jobs = await keralapsc.fetch({ max_notices: 10 }, mockCtx());
  assert.equal(jobs.length, 0);
});

test('keralapsc: all_notices returns expired gazettes too', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 20) });
  const jobs = await keralapsc.fetch({ all_notices: true, max_notices: 3 }, mockCtx());
  assert.equal(jobs.length, 3);
});

test('keralapsc: probe mode fetches only page 0 with no pacing delay', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 18) });
  const ctx = mockCtx({}, { maxPages: 1 });
  const jobs = await keralapsc.fetch({ max_notices: 10 }, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls.sleeps, undefined);
  assert.equal(jobs.length, 2);
});

test('keralapsc: pages after the first are fetched 2s apart and the crawl stops at a page with no live gazette', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 18) });
  const page1 = HTML.replace(/<tbody>[\s\S]*<\/tbody>/, `<tbody>
    <tr><td><a href="/extra-ordinary-gazette-date-01112026">EXTRA ORDINARY GAZETTE DATE 01/11/2026</a></td>
        <td>CAT.NO : 193/2026 TO CAT.NO : 200/2026</td>
        <td><time datetime="2026-12-10T12:00:00Z">10-12-2026</time></td></tr>
    </tbody>`);
  const ctx = mockCtx({ 1: page1 });
  const jobs = await keralapsc.fetch({ max_notices: 50 }, ctx);

  assert.deepEqual(ctx.calls.map((c) => c.url), [LIST_URL, `${LIST_URL}?page=1`, `${LIST_URL}?page=2`]);
  assert.deepEqual(ctx.calls.sleeps, [2000, 2000]);
  assert.ok(jobs.some((j) => j.url === 'https://www.keralapsc.gov.in/extra-ordinary-gazette-date-01112026'));
  assert.equal(new Set(jobs.map((j) => j.url)).size, jobs.length, 'urls are unique');
});

test('keralapsc: provider never disables TLS certificate verification', () => {
  assert.doesNotMatch(SOURCE, /rejectUnauthorized/);
  assert.doesNotMatch(SOURCE, /NODE_TLS_REJECT_UNAUTHORIZED/);
});
