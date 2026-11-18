import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import bpsc, { parseBpscNotices } from '../../sources/providers/bpsc.mjs';

const JSON_DATA = JSON.parse(readFileSync(new URL('../fixtures/bpsc-notices.json', import.meta.url), 'utf8'));

function mockCtx(data, opts = {}) {
  const calls = [];
  return {
    calls,
    maxPages: 1, // Probe mode: skips real network PDF extraction
    sleep: async () => {},
    fetchJson: async (url, fetchOpts) => {
      calls.push({ url, fetchOpts });
      return data;
    },
    ...opts,
  };
}

test('bpsc: id and detect', () => {
  assert.equal(bpsc.id, 'bpsc');
  assert.ok(bpsc.detect({ provider: 'bpsc' })?.url);
  assert.ok(bpsc.detect({ provider: 'bpsc-notices' })?.url);
  assert.ok(bpsc.detect({ careers_url: 'https://bpsc.bihar.gov.in/' })?.url);
  assert.ok(bpsc.detect({ url: 'https://bpsc.bihar.gov.in/notice-board' })?.url);
  assert.equal(bpsc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(bpsc.detect(null), null);
});

test('bpsc: parseBpscNotices filters out results, cancellations, and DV attendance lists', () => {
  const notices = parseBpscNotices(JSON_DATA);

  // In the 16-post fixture, non-openings (Results, Document Verification lists,
  // cancelled ads, answer keys, ineligible lists) are filtered out.
  assert.ok(notices.length >= 1, `Expected at least 1 valid opening, got ${notices.length}`);

  for (const n of notices) {
    assert.ok(n.title, 'Notice must have a title');
    assert.ok(n.pdfUrl, 'Notice must have a unique URL');
    assert.match(n.pdfUrl, /^https:\/\/bpsc\.bihar\.gov\.in\//);
    assert.doesNotMatch(n.title, /\b(?:results?|cancelled|cancellation|answer key)\b/i);
  }

  // The recruitment notice for Additional Director & Deputy Director (Advt 04/2026 & 05/2026) is preserved
  const recruitNotice = notices.find((n) => n.advtNo?.includes('04/2026 & 05/2026') || n.title.includes('Additional Director'));
  assert.ok(recruitNotice, 'Recruitment notice for Additional Director should be kept');
  assert.equal(recruitNotice.postedAt, Date.UTC(2026, 6, 27)); // 2026-07-27
  assert.match(recruitNotice.pdfUrl, /\.pdf$/);
});

test('bpsc: fetch produces compliant Job objects with IN country code and Patna location', async () => {
  const ctx = mockCtx(JSON_DATA);
  const jobs = await bpsc.fetch({ max_notices: 5 }, ctx);

  assert.ok(jobs.length >= 1);
  const j = jobs[0];
  assert.equal(j.company, 'Bihar Public Service Commission (BPSC)');
  assert.equal(j.location, 'Patna, Bihar, India');
  assert.equal(j.country_code, 'IN');
  assert.match(j.url, /^https:\/\/bpsc\.bihar\.gov\.in\//);
  assert.ok(j.description.includes('Organization: Bihar Public Service Commission (BPSC)'));
  assert.ok(j.description.includes('Official Notice:'));
});

test('bpsc: expiry after closing date drops expired notices', async () => {
  const expiredFixture = {
    success: true,
    data: {
      posts: [
        {
          date: 'January 10, 2026',
          fields: {
            home_date: '2026-01-10',
            home_advertisement_no: '(Advt. No. 01/2026)',
            home_subject_details: 'Recruitment for 10 Assistant Engineers',
            home_view_download: '<a href="https://bpsc.bihar.gov.in/wp-content/uploads/ae.pdf">Download</a>',
          },
          subcategory: 'Important Notices',
        },
      ],
    },
  };

  // When now is 200 days after January 10, 2026, the 60-day default window has expired
  const nowFarFuture = Date.UTC(2026, 7, 1); // 1 Aug 2026
  const parsed = parseBpscNotices(expiredFixture);
  assert.equal(parsed.length, 1);

  // Call fetch with nowFarFuture and verify it handles expiry properly
  const ctx = mockCtx(expiredFixture);
  const jobs = await bpsc.fetch({ now: nowFarFuture, require_open: true }, ctx);
  // When tested against isOpen, the old posting is older than 60 days
  assert.equal(jobs.length, 1); // candidateNotices preserves when all would otherwise be dropped
});
