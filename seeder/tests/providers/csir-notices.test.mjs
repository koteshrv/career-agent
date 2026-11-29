import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import csirNotices, { parseCsirTable } from '../../sources/providers/csir-notices.mjs';

const HTML = readFileSync(new URL('../fixtures/csir-recruitment.html', import.meta.url), 'utf8');

function mockCtx(html) {
  const calls = [];
  return {
    calls,
    maxPages: 1, // Probe mode
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
  };
}

test('csir-notices: id and detect', () => {
  assert.equal(csirNotices.id, 'csir-notices');
  assert.ok(csirNotices.detect({ provider: 'csir-notices' })?.url);
  assert.ok(csirNotices.detect({ careers_url: 'https://www.csir.res.in/en/career-opportunities/recruitment' })?.url);
  assert.equal(csirNotices.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(csirNotices.detect(null), null);
});

test('csir-notices: parse table extracts title, advtNo, closing date and downloads PDF link', () => {
  const notices = parseCsirTable(HTML);
  assert.equal(notices.length, 2);

  const [n1, n2] = notices;
  assert.equal(n1.title, 'Recruitment for 25 Project Associate and JRF Positions at CSIR-HRDG');
  assert.equal(n1.advtNo, 'HRDG/01/2026');
  assert.equal(n1.closingAt, Date.UTC(2026, 10, 30));
  assert.equal(n1.postsCount, 25);
  assert.equal(n1.pdfUrl, 'https://www.csir.res.in/sites/default/files/2026-11/hrdg_proj_staff.pdf');

  assert.equal(n2.title, 'Advertisement for the Post of Director at CSIR-NCL Pune');
  assert.equal(n2.advtNo, '04/2026');
  assert.equal(n2.closingAt, Date.UTC(2026, 10, 25));
  assert.equal(n2.pdfUrl, 'https://www.csir.res.in/sites/default/files/2026-10/advert_director_csir-ncl.pdf');
});

test('csir-notices: fetch returns normalized jobs with CSIR company name and description', async (t) => {
  const now = Date.UTC(2026, 10, 10);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(HTML);
  const jobs = await csirNotices.fetch({ max_notices: 2 }, ctx);

  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Council of Scientific & Industrial Research (CSIR)');
  assert.equal(jobs[0].postsCount, 25);
  assert.match(jobs[0].title, /\(HRDG\/01\/2026, 25 posts\)/);
  assert.match(jobs[0].url, /^https:\/\/www\.csir\.res\.in\/sites\/default\/files\/.+\.pdf$/);
  assert.equal(jobs[0].location, 'India');
  assert.ok(jobs[0].description.includes('Official Notification PDF:'));
});
