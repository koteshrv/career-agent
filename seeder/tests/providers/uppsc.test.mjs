import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import uppsc, { parseUppscNotices } from '../../sources/providers/uppsc.mjs';

const HTML = readFileSync(new URL('../fixtures/uppsc-notifications.html', import.meta.url), 'utf8');
const SOURCE = readFileSync(new URL('../../sources/providers/uppsc.mjs', import.meta.url), 'utf8');
const LIST_URL = 'https://uppsc.up.nic.in/CandidatePages/Notifications.aspx';

function mockCtx(html, opts = {}) {
  const calls = [];
  return {
    calls,
    maxPages: 1,
    sleep: async () => {},
    fetchText: async (url, fetchOpts) => {
      calls.push({ url, fetchOpts });
      return html;
    },
    ...opts,
  };
}

test('uppsc: id and detect', () => {
  assert.equal(uppsc.id, 'uppsc');
  assert.ok(uppsc.detect({ provider: 'uppsc' })?.url);
  assert.ok(uppsc.detect({ provider: 'uppsc-notices' })?.url);
  assert.ok(uppsc.detect({ careers_url: LIST_URL })?.url);
  assert.ok(uppsc.detect({ url: 'https://uppsc.up.nic.in/' })?.url);
  assert.equal(uppsc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(uppsc.detect(null), null);
});

test('uppsc: parse reads the Notifications table, closing date and official advertisement link', () => {
  const notices = parseUppscNotices(HTML);
  assert.equal(notices.length, 2);

  const [a5, a4] = notices;
  assert.equal(a5.title, 'MISCELLANEOUS EXAMINATION (Advt. No. A-5/E-1/2026)');
  assert.equal(a5.advtNo, 'A-5/E-1/2026');
  assert.equal(a5.mode, 'Examination');
  assert.equal(a5.noticeUrl, 'https://uppsc.up.nic.in/OuterPages/View_Advertisement.aspx?ID=751&flag=E');
  assert.equal(a5.postedAt, Date.UTC(2026, 10, 4)); // 04/11/2026
  assert.equal(a5.closingAt, Date.UTC(2026, 11, 4)); // 04/12/2026, application last date (not the fee date)

  assert.match(a4.title, /^SAMIKSHA ADHIKARI\/ SAHAYAK SAMIKSHA ADHIKARI \(Advt\. No\. A-4\/E-1\/2026\)$/);
  assert.equal(a4.noticeUrl, 'https://uppsc.up.nic.in/OuterPages/View_Advertisement.aspx?ID=307&flag=E');
  assert.equal(a4.closingAt, Date.UTC(2026, 10, 26)); // 26/11/2026
});

test('uppsc: parse ignores homepage-style dates and empty input', () => {
  assert.deepEqual(parseUppscNotices(''), []);
  assert.deepEqual(parseUppscNotices(null), []);
  assert.deepEqual(parseUppscNotices('<html><body>Visible upto 20/11/2026</body></html>'), []);
});

test('uppsc: rows without an official advertisement link are skipped and duplicates collapse', () => {
  const html = `
    <table id="ctl00_MainContent_GridView1">
      <tr><td><span id="x" title="Examination Name">NO LINK EXAM</span>
          <span id="y" title="Advertisement Number">Z-1/2026</span></td></tr>
      <tr><td><span id="a" title="Examination Name">DUP EXAM</span>
          <span id="b" title="Advertisement Number">B-1/2026</span>
          <span id="c" title="Online Application Form Filling Process Last Date">04/12/2026</span>
          <a href="../OuterPages/View_Advertisement.aspx?ID=9&amp;flag=E">View</a></td></tr>
      <tr><td><span id="d" title="Examination Name">DUP EXAM AGAIN</span>
          <a href="../OuterPages/View_Advertisement.aspx?ID=9&amp;flag=E">View</a></td></tr>
    </table>`;
  const notices = parseUppscNotices(html);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].noticeUrl, 'https://uppsc.up.nic.in/OuterPages/View_Advertisement.aspx?ID=9&flag=E');
});

test('uppsc: fetch returns IN jobs for open advertisements, one request, redirect refused', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 18) });

  const ctx = mockCtx(HTML);
  const jobs = await uppsc.fetch({ max_notices: 10 }, ctx);

  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, LIST_URL);
  assert.equal(ctx.calls[0].fetchOpts.redirect, 'error');

  assert.equal(jobs.length, 2);
  const [j1] = jobs;
  assert.equal(j1.company, 'Uttar Pradesh Public Service Commission (UPPSC)');
  assert.equal(j1.location, 'Prayagraj, Uttar Pradesh, India');
  assert.equal(j1.country_code, 'IN');
  assert.equal(j1.url, 'https://uppsc.up.nic.in/OuterPages/View_Advertisement.aspx?ID=751&flag=E');
  assert.equal(j1.postedAt, Date.UTC(2026, 10, 4));
  assert.equal(j1.closingAt, Date.UTC(2026, 11, 4));
  assert.ok(j1.description.includes('Application Closes: 04 Dec 2026'));
  assert.ok(j1.description.includes('Official Advertisement: https://uppsc.up.nic.in/OuterPages/View_Advertisement.aspx?ID=751&flag=E'));
});

test('uppsc: advertisements past the application closing date expire', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 6) });
  const jobs = await uppsc.fetch({ max_notices: 10 }, mockCtx(HTML));
  assert.equal(jobs.length, 0);
});

test('uppsc: all_notices returns expired advertisements too', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 6) });
  const jobs = await uppsc.fetch({ all_notices: true, max_notices: 10 }, mockCtx(HTML));
  assert.equal(jobs.length, 2);
});

test('uppsc: probe mode caps the number of jobs and makes exactly one request', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 18) });
  const ctx = mockCtx(HTML, { maxPages: 1 });
  const jobs = await uppsc.fetch({ max_notices: 1 }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(ctx.calls.length, 1);
});

test('uppsc: provider never disables TLS certificate verification', () => {
  assert.doesNotMatch(SOURCE, /rejectUnauthorized/);
  assert.doesNotMatch(SOURCE, /NODE_TLS_REJECT_UNAUTHORIZED/);
});
