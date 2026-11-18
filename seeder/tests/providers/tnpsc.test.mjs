import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import tnpsc, { parseTnpscTable } from '../../sources/providers/tnpsc.mjs';

const HTML = readFileSync(new URL('../fixtures/tnpsc-notifications.html', import.meta.url), 'utf8');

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

test('tnpsc: id and detect', () => {
  assert.equal(tnpsc.id, 'tnpsc');
  assert.ok(tnpsc.detect({ provider: 'tnpsc' })?.url);
  assert.ok(tnpsc.detect({ provider: 'tnpsc-notices' })?.url);
  assert.ok(tnpsc.detect({ careers_url: 'https://www.tnpsc.gov.in/English/Notification.aspx' })?.url);
  assert.ok(tnpsc.detect({ url: 'https://tnpsc.gov.in' })?.url);
  assert.equal(tnpsc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(tnpsc.detect(null), null);
});

test('tnpsc: parse table extracts notifications, dates, clean titles and PDF links', () => {
  const notices = parseTnpscTable(HTML);
  assert.ok(notices.length > 200, `Expected >200 notices, got ${notices.length}`);

  const [n1, n2, n3] = notices;

  // First notice
  assert.equal(n1.sNo, '1');
  assert.equal(n1.notiNo, '18/2024');
  assert.equal(n1.title, 'SPECIAL COMPETITIVE EXAMINATION (2024)');
  assert.equal(n1.pdfUrl, 'https://www.tnpsc.gov.in/Document/english/SCE%20English%20Final_.pdf');
  assert.equal(n1.applyUrl, 'http://tnpscexams.in/');
  assert.equal(n1.postedAt, Date.UTC(2024, 10, 25)); // 25/11/2024
  assert.equal(n1.closingAt, Date.UTC(2024, 11, 24)); // 24/12/2024
  assert.equal(n1.examDate, '08/02/2025 (FN)');

  // Second notice
  assert.equal(n2.sNo, '2');
  assert.equal(n2.notiNo, '16/2024');
  assert.equal(n2.title, 'COMBINED CIVIL SERVICES EXAMINATION (GROUP VA SERVICES)');
  assert.equal(n2.pdfUrl, 'https://www.tnpsc.gov.in/Document/english/Group%20V%20A%20ENGLISH_.pdf');
  assert.equal(n2.postedAt, Date.UTC(2024, 9, 17)); // 17/10/2024
  assert.equal(n2.closingAt, Date.UTC(2024, 10, 15)); // 15/11/2024

  // Third notice
  assert.equal(n3.notiNo, '13/2024');
  assert.equal(n3.title, 'ASSISTANT PUBLIC PROSECUTOR (GRADE II)');
  assert.equal(n3.pdfUrl, 'https://www.tnpsc.gov.in/Document/english/APP%20GRADE%20II%20ENGLISH_.pdf');
});

test('tnpsc: parse table handles empty or invalid HTML gracefully', () => {
  assert.deepEqual(parseTnpscTable(''), []);
  assert.deepEqual(parseTnpscTable('<html><body><div>No table here</div></body></html>'), []);
  assert.deepEqual(parseTnpscTable(null), []);
});

test('tnpsc: deduplicates identical PDF URLs', () => {
  const duplicateHtml = `
    <table id="noti_table">
      <tbody>
        <tr>
          <td>1</td><td>01/2026</td>
          <td><a href="../Document/english/test.pdf">Test Exam</a></td>
          <td>01/01/2026</td><td>31/01/2026</td><td>15/03/2026</td>
        </tr>
        <tr>
          <td>2</td><td>01/2026-Duplicate</td>
          <td><a href="../Document/english/test.pdf">Test Exam Duplicate</a></td>
          <td>01/01/2026</td><td>31/01/2026</td><td>15/03/2026</td>
        </tr>
      </tbody>
    </table>
  `;
  const notices = parseTnpscTable(duplicateHtml);
  assert.equal(notices.length, 1);
});

test('tnpsc: fetch returns normalized jobs when registration window is open', async (t) => {
  // Mock time inside the open registration window of 18/2024 (25 Nov 2024 - 24 Dec 2024)
  const now = Date.UTC(2024, 11, 1);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(HTML, 1);
  const jobs = await tnpsc.fetch({ max_notices: 2 }, ctx);

  assert.ok(jobs.length >= 1);
  const j1 = jobs[0];
  assert.equal(j1.company, 'Tamil Nadu Public Service Commission (TNPSC)');
  assert.equal(j1.location, 'Tamil Nadu, India');
  assert.equal(j1.country_code, 'IN');
  assert.match(j1.title, /SPECIAL COMPETITIVE EXAMINATION \(2024\)/);
  assert.match(j1.title, /Notification No\. 18\/2024/);
  assert.equal(j1.url, 'https://www.tnpsc.gov.in/Document/english/SCE%20English%20Final_.pdf');
  assert.equal(j1.postedAt, Date.UTC(2024, 10, 25));
  assert.equal(j1.closingAt, Date.UTC(2024, 11, 24));
  assert.ok(j1.description.includes('Organization: Tamil Nadu Public Service Commission (TNPSC)'));
  assert.ok(j1.description.includes('Registration Starts: 25 Nov 2024'));
  assert.ok(j1.description.includes('Registration Closes: 24 Dec 2024'));
  assert.ok(j1.description.includes('Date of Examination: 08/02/2025 (FN)'));
  assert.ok(j1.description.includes('Apply Online: http://tnpscexams.in/'));
});

test('tnpsc: fetch expires notices past their closing date', async (t) => {
  // Mock time well after 2024 notifications closed (e.g. 2026)
  const now = Date.UTC(2026, 5, 1);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(HTML, 1);
  // Default openOnly mode (entry.all_notices not set) filters out expired notices
  const jobs = await tnpsc.fetch({ max_notices: 10 }, ctx);
  assert.equal(jobs.length, 0, 'Closed notices must expire after closing date');
});

test('tnpsc: fetch with all_notices: true returns all notices regardless of expiry', async (t) => {
  const now = Date.UTC(2026, 5, 1);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(HTML, 1);
  const jobs = await tnpsc.fetch({ all_notices: true, max_notices: 3 }, ctx);
  assert.equal(jobs.length, 3);
  assert.equal(jobs[0].company, 'Tamil Nadu Public Service Commission (TNPSC)');
});
