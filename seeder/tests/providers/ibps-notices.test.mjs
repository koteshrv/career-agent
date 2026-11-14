import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ibpsNotices, { parseIbpsNotices } from '../../sources/providers/ibps-notices.mjs';

const HTML = readFileSync(new URL('../fixtures/ibps-crp-updates.html', import.meta.url), 'utf8');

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

test('ibps-notices: id and detect', () => {
  assert.equal(ibpsNotices.id, 'ibps-notices');
  assert.ok(ibpsNotices.detect({ provider: 'ibps-notices' })?.url);
  assert.ok(ibpsNotices.detect({ careers_url: 'https://www.ibps.in/crp-updates/' })?.url);
  assert.equal(ibpsNotices.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(ibpsNotices.detect(null), null);
});

test('ibps-notices: parse notices filters non-job advisories and extracts dates and posts', () => {
  const notices = parseIbpsNotices(HTML);
  // Fraudulent websites notice was dropped, keeping 3 CRP notifications
  assert.equal(notices.length, 3);

  const [n1, n2, n3] = notices;
  assert.match(n1.title, /Notification for Common Recruitment Process for CRP- PO\/MTs-XVI/);
  assert.equal(n1.postedAt, Date.UTC(2026, 6, 1)); // 01 Jul 26
  assert.equal(n1.postsCount, 3000);
  assert.equal(n1.pdfUrl, 'https://www.ibps.in/wp-content/uploads/Detailed-Notification_CRP-PO-XVI_Final_V1_30.06.2026.pdf');

  assert.match(n2.title, /Notification for Common Recruitment Process for CRP- SPL-XVI/);
  assert.match(n3.title, /Window Notification for CRP-PO\/MTs -XVI and SPL-XVI/);
});

test('ibps-notices: fetch emits jobs with company and formatted description', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await ibpsNotices.fetch({ max_notices: 2 }, ctx);

  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Institute of Banking Personnel Selection (IBPS)');
  assert.equal(jobs[0].postsCount, 3000);
  assert.match(jobs[0].title, /\(3000 posts\)/);
  assert.match(jobs[0].url, /^https:\/\/www\.ibps\.in\/wp-content\/uploads\/.+\.pdf$/);
  assert.equal(jobs[0].location, 'India');
  assert.ok(jobs[0].description.includes('Official Notification PDF:'));
});
