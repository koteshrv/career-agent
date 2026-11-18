import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import iocl, { parseIoclNotices } from '../../sources/providers/iocl.mjs';

const HTML = readFileSync(new URL('../fixtures/iocl-latest-job-opening.html', import.meta.url), 'utf8');
const LIST = 'https://iocl.com/latest-job-opening';

function mockCtx(html = HTML) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      return html;
    },
  };
}

const EXECUTIVES = 'https://iocl.com/admin/img/UploadedFiles/LatestJobOpening/Files/DetailedAd14082026.pdf';

test('iocl: id and detect', () => {
  assert.equal(iocl.id, 'iocl');
  assert.ok(iocl.detect({ provider: 'iocl' })?.url);
  assert.ok(iocl.detect({ careers_url: LIST })?.url);
  assert.ok(iocl.detect({ careers_url: 'https://www.iocl.com/latest-job-opening' })?.url);
  assert.equal(iocl.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(iocl.detect(null), null);
});

test('iocl: groups each notice block once, drops results and shortlists, keeps dates from link text', () => {
  const notices = parseIoclNotices(HTML);
  // 471 notice blocks in the fixture: 156 are results or shortlists, and 6 repeat a URL.
  assert.equal(notices.length, 309);
  assert.equal(new Set(notices.map((n) => n.url)).size, notices.length);
  assert.doesNotMatch(notices.map((n) => n.title).join('\n'), /provisionally short|final result/i);

  const exec = notices.find((n) => n.url === EXECUTIVES);
  assert.ok(exec, 'CBT executives notice is present');
  assert.equal(exec.title, 'Recruitment of Executives in Indian Oil Corporation Limited through Computer Based Test (CBT) - 2026');
  assert.equal(exec.postedAt, Date.UTC(2026, 7, 14));
  // Closing is the Apply Online "End Date", not the 30/11/2026 travel-claim date.
  assert.equal(exec.closingAt, Date.UTC(2026, 8, 3));
});

test('iocl: no link points at a login or apply portal', () => {
  for (const n of parseIoclNotices(HTML)) {
    assert.ok(n.url.startsWith('https://iocl.com/'), n.url);
    assert.doesNotMatch(n.url, /ibps|login|apps\.indianoil|ioclapply/i);
  }
});

test('iocl: duplicate blocks in one page are kept once', () => {
  assert.equal(parseIoclNotices(HTML + HTML).length, 309);
});

test('iocl: parse handles empty and malformed input', () => {
  assert.deepEqual(parseIoclNotices(''), []);
  assert.deepEqual(parseIoclNotices(null), []);
  assert.deepEqual(parseIoclNotices('<div class="download"><a>x</a></div>'), []);
});

test('iocl: no notice is open on 18 Nov 2026 (every window in the fixture has closed)', async () => {
  const ctx = mockCtx();
  const jobs = await iocl.fetch({ now: Date.UTC(2026, 10, 18, 6) }, ctx);
  assert.deepEqual(ctx.calls, [LIST], 'one listing request per run');
  assert.equal(jobs.length, 0);
});

test('iocl: a notice is open while its apply window runs, then expires', async () => {
  const during = await iocl.fetch({ now: Date.UTC(2026, 8, 3, 12) }, mockCtx());
  const exec = during.find((j) => j.url === EXECUTIVES);
  assert.ok(exec, 'open on the closing day');
  assert.equal(exec.company, 'Indian Oil Corporation Limited (IOCL)');
  assert.equal(exec.location, 'India');
  assert.equal(exec.country_code, 'IN');
  assert.equal(exec.closingAt, Date.UTC(2026, 8, 3));
  assert.ok(exec.description.includes(`Official Notice: ${EXECUTIVES}`));

  const after = await iocl.fetch({ now: Date.UTC(2026, 8, 4) }, mockCtx());
  assert.ok(!after.some((j) => j.url === EXECUTIVES), 'gone the day after the window closes');
});

test('iocl: fixture-only check of the open rule with an injected now', async () => {
  // At 10 Sep 2026 only the Poly Butadiene Rubber recruitment (window to 17 Sep) is open.
  const jobs = await iocl.fetch({ now: Date.UTC(2026, 8, 10) }, mockCtx());
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Recruitment of Experienced Professionals (Poly Butadiene Rubber) in IndianOil');
  assert.equal(jobs[0].closingAt, Date.UTC(2026, 8, 17));
});

test('iocl: description carries metadata and link only, not notice or link text', async () => {
  const [job] = await iocl.fetch({ now: Date.UTC(2026, 8, 10) }, mockCtx());
  assert.doesNotMatch(job.description, /syllabus|click here|apply online/i);
});
