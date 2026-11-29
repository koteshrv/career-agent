import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import coalIndia, { parseCoalIndiaNotices } from '../../sources/providers/coal-india.mjs';

const HTML = readFileSync(new URL('../fixtures/coal-india-jobs.html', import.meta.url), 'utf8');
const TODAY = Date.UTC(2026, 10, 18); // fixture capture date

const ROW = (title, href = 'https://d3u7ubx0okog7j.cloudfront.net/documents/x.pdf') => `
<tr>
    <td>
        <div class="hindi">
            <a href="${href}" target="_blank">
                <div style="margin-left:15px">
                    ${title} &nbsp;&nbsp;
                    <span><img src="/static/images/new.db3593499fc8.gif"></span>
                </div>
            </a>
        </div>
    </td>
</tr>`;

function mockCtx(html, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
    ...extra,
  };
}

test('coal-india: id and detect', () => {
  assert.equal(coalIndia.id, 'coal-india');
  assert.ok(coalIndia.detect({ provider: 'coal-india' })?.url);
  assert.ok(coalIndia.detect({ careers_url: 'https://www.coalindia.in/career-cil/jobs-coal-india/' })?.url);
  assert.equal(coalIndia.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(coalIndia.detect(null), null);
});

test('coal-india: parse reads every notice row and drops results, selection lists and corrigenda', () => {
  const notices = parseCoalIndiaNotices(HTML);
  assert.equal(notices.length, 176); // 192 rows, minus results, lists, corrigenda, cancellations, interview notices
  for (const n of notices) {
    assert.ok(n.title.length > 0);
    assert.match(n.url, /^https:\/\//);
    assert.doesNotMatch(n.title, /\b(?:corrigendum|cancellation|selection list|admit card)\b/i);
  }
  assert.equal(new Set(notices.map((n) => n.url)).size, notices.length);

  const bccl = notices.find((n) => /ADVISOR \(EXCAVATION\) AT BCCL/i.test(n.title));
  assert.equal(bccl.postedAt, Date.UTC(2026, 10, 2)); // "DATED 02.11.2026" in the title
  assert.equal(bccl.closingAt, undefined);
});

test('coal-india: undated rows: only the 2 "new"-badged ones are kept; 121 old archive rows are dropped', () => {
  const notices = parseCoalIndiaNotices(HTML);
  const undated = notices.filter((n) => n.postedAt === undefined && n.closingAt === undefined);
  assert.equal(undated.length, 121);
  assert.equal(undated.filter((n) => n.isNew).length, 2);
  assert.equal(notices.filter((n) => n.isNew).length, 3); // the BCCL advert (dated 02.11.2026) also carries the badge
});

test('coal-india: fetch with injected now emits IN jobs, subsidiary employer and dated notice', async () => {
  const ctx = mockCtx(HTML, { now: TODAY });
  const jobs = await coalIndia.fetch({ max_notices: 500 }, ctx);
  assert.deepEqual(ctx.calls.map((c) => c.url), ['https://www.coalindia.in/career-cil/jobs-coal-india/']);
  // 122 before the recency rule. Now: the dated BCCL notice (posted 02.11.2026) + 2 undated rows with the "new" badge.
  assert.equal(jobs.length, 3);
  const bccl = jobs.find((j) => /ADVISOR \(EXCAVATION\) AT BCCL/i.test(j.title));
  assert.equal(bccl.company, 'Bharat Coking Coal Limited');
  assert.equal(bccl.country_code, 'IN');
  assert.equal(bccl.location, 'India');
  assert.match(bccl.description, /Organization: Bharat Coking Coal Limited \(subsidiary of Coal India Limited\)/);
  assert.ok(jobs.some((j) => j.company === 'Coal India Limited'));
});

test('coal-india: undated row without a "new" badge is dropped, with one kept; a bare year in the title is not a recency signal', async () => {
  const row = (title, badge) => `<tr><td><a href="https://d3u7ubx0okog7j.cloudfront.net/documents/${title.length}.pdf"><div style="margin-left:15px">${title}${badge ? ' <span><img src="/static/images/new.db3593499fc8.gif"></span>' : ''}</div></a></td></tr>`;
  const html = `<table>${row('Recruitment of Management Trainees on the basis of GATE-2026 Score', false)}${row('Advertisement for Engagement of Advisor (Legal) in CIL', true)}${row('Advertisement for Engagement of Advisor (Medical) in CIL', false)}</table>`;
  const jobs = await coalIndia.fetch({}, mockCtx(html, { now: TODAY }));
  assert.deepEqual(jobs.map((j) => j.title), ['Advertisement for Engagement of Advisor (Legal) in CIL']);
});

test('coal-india: closing date in the title is authoritative', async () => {
  const html = ROW('NOTICE dated 14.10.2026 for Engagement of Advisor (Finance) in CIL. Last date of receipt of application 30.12.2026', 'https://d3u7ubx0okog7j.cloudfront.net/documents/a.pdf')
    + ROW('NOTICE dated 14.10.2025 for Engagement of Advisor (Civil). Last date of receipt of application 25.03.2026', 'https://d3u7ubx0okog7j.cloudfront.net/documents/b.pdf')
    + ROW('Notice for Interview for the post of Medical Executives', 'https://www.coalindia.in/x/');
  const notices = parseCoalIndiaNotices(`<table>${html}</table>`);
  assert.equal(notices.length, 2);
  assert.equal(notices[0].closingAt, Date.UTC(2026, 11, 30));
  assert.equal(notices[1].closingAt, Date.UTC(2026, 2, 25));

  const jobs = await coalIndia.fetch({}, mockCtx(`<table>${html}</table>`, { now: TODAY }));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].closingAt, Date.UTC(2026, 11, 30));
});

test('coal-india: dated notice expires 6 months after posting; badged undated rows stay while listed', async () => {
  const jobs = (now) => coalIndia.fetch({ max_notices: 500 }, mockCtx(HTML, { now })).then((j) => j.length);
  const day = 86_400_000;
  // The BCCL notice posted 2026-11-02 ends 6 months later; the two badged undated rows stay while listed.
  assert.equal(await jobs(Date.UTC(2026, 10, 2) + 179 * day), 3);
  assert.equal(await jobs(Date.UTC(2026, 10, 2) + 181 * day), 2);
  assert.equal(await jobs(Date.UTC(2030, 0, 1)), 2);
});
