import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ukpsc, { parseUkpscNotices } from '../../sources/providers/ukpsc.mjs';

// Homepage announcement feed (fresh capture, 2026-11-18). The recruitment table
// (ukpsc-recruitment.html) has no titles, so the provider does not read it.
const HTML = readFileSync(new URL('../fixtures/ukpsc-home.html', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 10, 18); // 2026-11-18, fixed clock
const DAY = 86_400_000;

function mockCtx(html) {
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

// One feed item, same markup as the live homepage.
const ITEM = (date, label, title, href = 'https://psc.uk.gov.in/candidate-corner/recruitment') => `
<li><a href="${href}"><span class="new-announcement"> <img src="x" title="new"> </span><span class="announcement-date">${date}</span>
                ${title}                <span class="under-section">( ${label} )</span></a></li>`;

test('ukpsc: id and detect', () => {
  assert.equal(ukpsc.id, 'ukpsc');
  assert.ok(ukpsc.detect({ provider: 'ukpsc' })?.url);
  assert.ok(ukpsc.detect({ careers_url: 'https://psc.uk.gov.in/candidate-corner/recruitment' })?.url);
  assert.equal(ukpsc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(ukpsc.detect(null), null);
});

test('ukpsc: parse keeps only advertisements from the live feed', () => {
  const notices = parseUkpscNotices(HTML);
  assert.deepEqual(notices.map((n) => n.title), [
    'Uttarakhand Combined State (Civil) Lower Subordinate Service Examination- 2026-- Notification, Advertisement and Online Application',
    'Directorate of Geology and Mining, Uttarakhand – Assistant Geologist, Mining Officer and Assistant Chemist (Group ‘B’) Examination – 2026 --Notification, Detailed Notification, Check List, Self Declaration regarding Difference in Name',
  ]);
  assert.equal(notices[0].postedAt, Date.UTC(2026, 10, 6));
  assert.equal(notices[1].postedAt, Date.UTC(2026, 9, 7));
  for (const n of notices) assert.equal(n.closingAt, undefined);
});

test('ukpsc: each notice gets its own URL on the official site (fragment is never fetched)', () => {
  const notices = parseUkpscNotices(HTML);
  assert.equal(new Set(notices.map((n) => n.url)).size, notices.length);
  for (const n of notices) assert.match(n.url, /^https:\/\/psc\.uk\.gov\.in\/candidate-corner\/recruitment#notice\/[0-9a-f]{16}$/);
});

test('ukpsc: drops results, answer keys, admit cards, objections, interviews, memos, panels and form-only notices', () => {
  const html = [
    ITEM('06-11-2026', 'Results', 'Judicial Service Civil Judge Exam-2023-- Notification, Selection Result, Cut Off Marks'),
    ITEM('06-11-2026', 'Recruitment', 'Assistant Conservator of Forest Combined Examination-2025-- Notification, Disqualified/Candidature Cancelled List'),
    ITEM('06-11-2026', 'Recruitment', 'Personal Assistant Exam-2025-- Detailed Notification regarding Submit Exam Fee and Format 02,03 and 04'),
    ITEM('06-11-2026', 'Recruitment', 'Additional Private Secretary Exam-2024 -- Office Memo ( Representation Disposal)'),
    ITEM('16-10-2026', 'Recruitment Notification', 'Renewal of the Panel of Advocates-- Notification, Detailed Notification, Biodata Format'),
    ITEM('13-10-2026', 'Recruitment', 'Judicial Service Civil Judge (Junior Division) Exam-2023-- Link for Download Online Application Form', 'https://pscuk.net.in/'),
    ITEM('07-10-2026', 'Recruitment', 'Combined State Civil/Upper Subordinate Services Examination-2026 -- Edit/Correction of Online Application Form'),
    ITEM('12-10-2026', 'Answer Key', 'Asst. Review Officer Exam-2025-- Notification, Provisional Answer Key'),
    ITEM('17-11-2026', 'Admit Card', 'Combined State Civil/Upper Subordinate Services Examination-2026-- Notification regarding Admit Card'),
    ITEM('22-10-2026', 'Interview', 'District Sports Officer Exam-2025-- Notification, Interview Memo'),
    ITEM('13-10-2026', 'Tenders', 'Office Notice for Taking Quotation Rates -- Advertisement for tile works'),
    ITEM('14-10-2026', 'Recruitment', 'Uttarakhand Advertisement for Assistant Teacher-- Notification'),
  ].join('\n');
  const notices = parseUkpscNotices(html);
  assert.deepEqual(notices.map((n) => n.title), ['Uttarakhand Advertisement for Assistant Teacher-- Notification']);
});

test('ukpsc: fetch requests the homepage once and emits open advertisements with IN country code', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await ukpsc.fetch({ now: NOW }, ctx);
  assert.deepEqual(ctx.calls, ['https://psc.uk.gov.in/']);
  assert.equal(jobs.length, 2);
  const j = jobs[0];
  assert.equal(j.country_code, 'IN');
  assert.equal(j.company, 'Uttarakhand Public Service Commission (UKPSC)');
  assert.equal(j.location, 'Haridwar, Uttarakhand, India');
  assert.equal(j.closingAt, undefined);
  assert.match(j.description, /Notice Date: \d/);
});

test('ukpsc: undated-close notices stay open 6 months from posting, then drop', async () => {
  const titles = async (now) => (await ukpsc.fetch({ now }, mockCtx(HTML))).length;
  // Geology notice posted 2026-10-07: open until 2027-04-05 (180 days). Combined State posted 2026-11-06: until 2027-05-05.
  assert.equal(await titles(Date.UTC(2027, 3, 1)), 2);
  assert.equal(await titles(Date.UTC(2027, 3, 20)), 1);
  assert.equal(await titles(Date.UTC(2027, 4, 10)), 0);
  assert.equal(await titles(NOW + 1 * DAY), 2);
});
