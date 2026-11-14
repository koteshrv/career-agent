import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sbiNotices, { parseSbiNotices } from '../../sources/providers/sbi-notices.mjs';

const HTML = readFileSync(new URL('../fixtures/sbi-notice-openings.html', import.meta.url), 'utf8');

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

test('sbi-notices: id and detect', () => {
  assert.equal(sbiNotices.id, 'sbi-notices');
  assert.ok(sbiNotices.detect({ provider: 'sbi-notices' })?.url);
  assert.equal(sbiNotices.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(sbiNotices.detect(null), null);
});

test('sbi-notices: parse notices extracts advtNo, heading, dates, English PDF and posts', () => {
  const notices = parseSbiNotices(HTML);
  assert.equal(notices.length, 2);

  const [n1, n2] = notices;
  assert.equal(n1.advtNo, 'CRPD/SCO/2026-27/29');
  assert.equal(n1.heading, 'RECRUITMENT OF SPECIALIST CADRE OFFICER ON REGULAR BASIS');
  assert.equal(n1.postedAt, Date.UTC(2026, 10, 4));
  assert.equal(n1.closingAt, Date.UTC(2026, 10, 25));
  assert.match(n1.pdfUrl, /^https:\/\/sbi\.bank\.in\/documents\/.+\.pdf/);

  assert.equal(n2.advtNo, 'CRPD/SCO/2026-27/28');
  assert.equal(n2.postsCount, 50);
});

test('sbi-notices: fetch filters still-open notices and formats jobs', async (t) => {
  const now = Date.UTC(2026, 10, 10);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(HTML);
  const jobs = await sbiNotices.fetch({ max_notices: 5 }, ctx);

  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'State Bank of India');
  assert.match(jobs[0].title, /CRPD\/SCO\/2026-27\/29/);
  assert.equal(jobs[1].postsCount, 50);
  assert.match(jobs[1].title, /CRPD\/SCO\/2026-27\/28/);
  assert.match(jobs[0].url, /^https:\/\/sbi\.bank\.in\/documents\/.+\.pdf/);
  assert.equal(jobs[0].location, 'India');
  assert.ok(jobs[0].description.includes('Official Advertisement PDF:'));
});
