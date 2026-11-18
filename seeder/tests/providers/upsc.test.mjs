import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import upsc, { parseUpscNotices, buildUpscJobs } from '../../sources/providers/upsc.mjs';
import { DEFAULT_USER_AGENT } from '../../sources/providers/_pdf-notice-helper.mjs';

const HTML = readFileSync(new URL('../fixtures/upsc-recruitment-advertisements.html', import.meta.url), 'utf8');
const PDF = 'https://www.upsc.gov.in/sites/default/files/AdvtNo-13-2026-Engl-131126_0.pdf';

function mockCtx(html, maxPages = 1) {
  const calls = [];
  return {
    calls,
    maxPages,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
  };
}

test('upsc: id and detect', () => {
  assert.equal(upsc.id, 'upsc');
  assert.ok(upsc.detect({ provider: 'upsc' })?.url);
  assert.ok(upsc.detect({ careers_url: 'https://www.upsc.gov.in/recruitment/recruitment-advertisement' })?.url);
  assert.ok(upsc.detect({ url: 'https://upsc.gov.in' })?.url);
  assert.equal(upsc.detect({ careers_url: 'https://uppsc.gov.in/notifications' }), null);
  assert.equal(upsc.detect({ careers_url: 'https://example.com/upsc.gov.in' }), null);
  assert.equal(upsc.detect(null), null);
});

test('upsc: parse fixture yields the advertisement number, title and PDF link', () => {
  const notices = parseUpscNotices(HTML);
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0], {
    title: 'Advertisement No. 13-2026',
    advtNo: '13-2026',
    pdfUrl: PDF,
  });
});

test('upsc: parse handles empty or non-listing HTML', () => {
  assert.deepEqual(parseUpscNotices(''), []);
  assert.deepEqual(parseUpscNotices(null), []);
  assert.deepEqual(parseUpscNotices('<html><body><ul><li>Nothing here</li></ul></body></html>'), []);
});

test('upsc: duplicate PDF links collapse to one notice', () => {
  const dup = '<li>Advertisement No.5 - 2026 <a href="/sites/default/files/a.pdf">x</a></li>'
    + '<li>Advertisement No.5 - 2026 <a href="/sites/default/files/a.pdf">y</a></li>';
  const notices = parseUpscNotices(dup);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].pdfUrl, 'https://www.upsc.gov.in/sites/default/files/a.pdf');
});

test('upsc: expiry follows the closing date; no closing date means open while listed', () => {
  const notices = parseUpscNotices(HTML);
  const now = Date.UTC(2026, 10, 18);
  const pastClose = new Map([[PDF, { text: '', deadline: Date.UTC(2026, 10, 1) }]]);
  assert.equal(buildUpscJobs(notices, pastClose, now).length, 0);

  const futureClose = new Map([[PDF, { text: '', deadline: Date.UTC(2026, 11, 10) }]]);
  const [open] = buildUpscJobs(notices, futureClose, now);
  assert.equal(open.closingAt, Date.UTC(2026, 11, 10));
  assert.ok(open.description.includes('Closing Date: 10 Dec 2026'));

  const [noDeadline] = buildUpscJobs(notices, new Map(), now);
  assert.equal(noDeadline.closingAt, undefined);
  assert.equal(noDeadline.url, PDF);
});

test('upsc: fetch returns the normalized job without touching PDFs in probe mode', async () => {
  const ctx = mockCtx(HTML, 1);
  const jobs = await upsc.fetch({ max_notices: 5 }, ctx);

  assert.equal(jobs.length, 1);
  const [j] = jobs;
  assert.equal(j.title, 'Advertisement No. 13-2026');
  assert.equal(j.url, PDF);
  assert.equal(j.company, 'Union Public Service Commission (UPSC)');
  assert.equal(j.location, 'India');
  assert.equal(j.country_code, 'IN');
  assert.ok(j.description.includes(`Official Notice PDF: ${PDF}`));

  // Only the listing page is requested; no PDF downloads in probe mode.
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, 'https://www.upsc.gov.in/recruitment/recruitment-advertisement');
  assert.equal(ctx.calls[0].opts.headers['User-Agent'], DEFAULT_USER_AGENT);
});

test('upsc: fetch honours max_notices', async () => {
  const twoNotices = HTML + '<li>Advertisement No.14 - 2026 <a href="/sites/default/files/AdvtNo-14-2026.pdf">x</a></li>';
  const jobs = await upsc.fetch({ max_notices: 1 }, mockCtx(twoNotices, 1));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Advertisement No. 13-2026');
});
