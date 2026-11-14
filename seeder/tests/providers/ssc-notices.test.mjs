import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sscNotices, { parseSscNoticeBoard, sscAttachmentUrl } from '../../sources/providers/ssc-notices.mjs';

const JSON_DATA = JSON.parse(readFileSync(new URL('../fixtures/ssc-notice-boards.json', import.meta.url), 'utf8'));

function mockCtx(data) {
  const calls = [];
  return {
    calls,
    maxPages: 1, // Probe mode
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      return data;
    },
  };
}

test('ssc-notices: id and detect', () => {
  assert.equal(sscNotices.id, 'ssc-notices');
  assert.ok(sscNotices.detect({ provider: 'ssc-notices' })?.url);
  assert.ok(sscNotices.detect({ careers_url: 'https://ssc.gov.in/portal/notice-board' })?.url);
  assert.equal(sscNotices.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(sscNotices.detect(null), null);
});

test('ssc-notices: attachment URL normalizes backslashes to forward slashes', () => {
  const url = sscAttachmentUrl('uploads\\masterData\\NoticeBoards\\notice.pdf');
  assert.equal(url, 'https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/notice.pdf');
  assert.equal(sscAttachmentUrl(null), null);
});

test('ssc-notices: parseNoticeBoard extracts headline, attachments and dates', () => {
  const notices = parseSscNoticeBoard(JSON_DATA);
  assert.equal(notices.length, 2);

  const [n1, n2] = notices;
  assert.equal(n1.id, '1997jbnok58mxwixyntdm');
  assert.match(n1.headline, /Identity Verification/);
  assert.match(n1.pdfUrl, /^https:\/\/ssc\.gov\.in\/api\/attachment\/.+\.pdf$/);
  assert.equal(n1.postedAt, new Date('2026-11-07T15:35:11.515Z').getTime());
  assert.equal(n1.closingAt, new Date('2026-11-20T23:59:59.000Z').getTime());

  // n2 has posts count in title
  assert.equal(n2.postsCount, 120);
});

test('ssc-notices: fetch formats jobs correctly with postsCount and dates', async () => {
  const ctx = mockCtx(JSON_DATA);
  const jobs = await sscNotices.fetch({ max_notices: 2 }, ctx);

  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Staff Selection Commission (SSC)');
  assert.match(jobs[0].url, /^https:\/\/ssc\.gov\.in\/api\/attachment\/.+\.pdf$/);
  assert.equal(jobs[1].postsCount, 120);
  assert.match(jobs[1].title, /\(120 posts\)/);
  assert.equal(jobs[0].location, 'India');
});
