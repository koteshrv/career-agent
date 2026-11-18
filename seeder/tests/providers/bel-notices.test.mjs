import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import belNotices, { parseBelNotices, parseBelLocation } from '../../sources/providers/bel-notices.mjs';

const HTML = readFileSync(new URL('../fixtures/bel-job-notifications.html', import.meta.url), 'utf8');

function mockCtx(html, maxPages) {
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

test('bel-notices: id and detect', () => {
  assert.equal(belNotices.id, 'bel-notices');
  assert.ok(belNotices.detect({ provider: 'bel-notices' })?.url);
  assert.ok(belNotices.detect({ provider: 'bel' })?.url);
  assert.ok(belNotices.detect({ careers_url: 'https://bel-india.in/job-notifications/' })?.url);
  assert.equal(belNotices.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(belNotices.detect(null), null);
});

test('bel-notices: location normalization', () => {
  assert.equal(parseBelLocation('BEL Ghaziabad'), 'Ghaziabad, Uttar Pradesh');
  assert.equal(parseBelLocation('BEL KOTDWAR'), 'Kotdwar, Uttarakhand');
  assert.equal(parseBelLocation('BEL NAVI Mumbai'), 'Navi Mumbai, Maharashtra');
  assert.equal(parseBelLocation('Bengaluru'), 'Bengaluru, Karnataka');
  assert.equal(parseBelLocation('New Delhi/Bengaluru.'), 'New Delhi, Delhi');
  assert.equal(parseBelLocation('', 'Trainee Engineer for Bengaluru Unit'), 'Bengaluru, Karnataka');
  assert.equal(parseBelLocation(''), 'India');
});

test('bel-notices: parse notices extracts cards, dates, locations, and skips certificate templates', () => {
  const notices = parseBelNotices(HTML);
  assert.equal(notices.length, 8);

  const [n1, n2, n3, n4, n5, n6, n7, n8] = notices;

  // n1: Graduate Apprentices Ghaziabad
  assert.equal(n1.title, 'Selection of Graduate Apprentices in BEL Ghaziabad');
  assert.equal(n1.location, 'Ghaziabad, Uttar Pradesh');
  assert.equal(n1.closingAt, Date.UTC(2026, 10, 30));
  assert.equal(n1.pdfUrl, 'https://bel-india.in/wp-content/uploads/2026/11/Graduate-Adv.pdf');
  assert.ok(n1.id.startsWith('bel-'));

  // n2: Trainee Engineer Kotdwar - primary PDF selected, not category certificate
  assert.equal(n2.title, 'WALK-IN SELECTION FOR THE POST OF TRAINEE ENGINEER-I FOR BEL KOTDWAR');
  assert.equal(n2.location, 'Kotdwar, Uttarakhand');
  assert.equal(n2.closingAt, Date.UTC(2026, 10, 26));
  assert.equal(n2.pdfUrl, 'https://bel-india.in/wp-content/uploads/2026/11/AdvertisementTE-I.pdf');
  assert.equal(n2.applyUrl, 'https://jobapply.in/bel2026kotdwarte');

  // n4: MIT Finance
  assert.equal(n4.closingAt, Date.UTC(2026, 10, 20));
  assert.equal(n4.pdfUrl, 'https://bel-india.in/wp-content/uploads/2026/10/MIT-Ad.-English.pdf');

  // n5: Probationary Engineer with Digialm apply URL
  assert.equal(n5.closingAt, undefined);
  assert.equal(n5.pdfUrl, 'https://bel-india.in/wp-content/uploads/2026/10/External-Ad-2026-English-1.pdf');
  assert.equal(n5.applyUrl, 'https://cdn.digialm.com/EForms/configuredHtml/33192/103061/uPVtXzjwivanf3RWlN/Index.html');

  // n8: Apprentices Navi Mumbai
  assert.equal(n8.location, 'Navi Mumbai, Maharashtra');
  assert.equal(n8.closingAt, Date.UTC(2026, 9, 12));
});

test('bel-notices: fetch formats jobs with country_code, employer, location and PDF URL', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await belNotices.fetch({ max_notices: 10 }, ctx);

  // Expired notices (05-11, 27-10, 12-10) are filtered out, remaining 5 active notices are returned
  assert.equal(jobs.length, 5);
  const j1 = jobs[0];
  assert.equal(j1.company, 'Bharat Electronics Limited');
  assert.equal(j1.country_code, 'IN');
  assert.equal(j1.location, 'Ghaziabad, Uttar Pradesh');
  assert.match(j1.url, /^https:\/\/bel-india\.in\/wp-content\/uploads\/.+\.pdf$/);
  assert.ok(j1.description.includes('Organization: Bharat Electronics Limited (BEL)'));
  assert.ok(j1.description.includes('Official Notification PDF:'));
  assert.ok(j1.id.startsWith('bel-'));
});

test('bel-notices: probe mode caps results to 3', async () => {
  const ctx = mockCtx(HTML, 1);
  const jobs = await belNotices.fetch({ max_notices: 10 }, ctx);
  assert.equal(jobs.length, 3);
});
