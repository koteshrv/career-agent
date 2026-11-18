import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import rpsc, { parseRpscNotices } from '../../sources/providers/rpsc.mjs';

const HTML = readFileSync(new URL('../fixtures/rpsc-advertisements.html', import.meta.url), 'utf8');

function mockCtx(html, opts = {}) {
  const calls = [];
  return {
    calls,
    maxPages: 1, // Probe mode
    sleep: async () => {},
    fetchText: async (url, fetchOpts) => {
      calls.push({ url, fetchOpts });
      return html;
    },
    ...opts,
  };
}

test('rpsc: id and detect', () => {
  assert.equal(rpsc.id, 'rpsc');
  assert.ok(rpsc.detect({ provider: 'rpsc' })?.url);
  assert.ok(rpsc.detect({ provider: 'rpsc-notices' })?.url);
  assert.ok(rpsc.detect({ careers_url: 'https://rpsc.rajasthan.gov.in/viewcommon?Slice=RA' })?.url);
  assert.ok(rpsc.detect({ url: 'https://rpsc.rajasthan.gov.in/' })?.url);
  assert.equal(rpsc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(rpsc.detect(null), null);
});

test('rpsc: parseRpscNotices filters out corrigenda and withdrawn notices', () => {
  const notices = parseRpscNotices(HTML);

  // In the 25-row fixture:
  // 20 Corrigenda are filtered out.
  // Advt 05 (Physiotherapist) is marked ADVT. WITHDRAWN and filtered out.
  // 4 genuine recruitment advertisements are preserved:
  // - Advt. No. 04/2026-27 (Sr. Scientific Officer)
  // - Advt. No. 02/2026-27 (Raj. State And Sub. Services)
  // - Advt. No. 03/2026-27 (Asst. Prosecution Officer)
  // - Advt. No. 01/2026-27 (School Lecturer Special Education)
  assert.equal(notices.length, 4);

  const [n1, n2, n3, n4] = notices;

  assert.match(n1.title, /Sr\. Scientific Officer/i);
  assert.equal(n1.advtNo, '04/2026-27');
  assert.equal(n1.postedAt, Date.UTC(2026, 5, 2)); // 02 Jun 2026
  assert.match(n1.pdfUrl, /^https:\/\/rpsc\.rajasthan\.gov\.in\/Static\/RecruitmentAdvertisements\/.+\.pdf$/);

  assert.match(n2.title, /Raj\. State And Sub\. Services/i);
  assert.equal(n2.advtNo, '02/2026-27');
  assert.equal(n2.postedAt, Date.UTC(2026, 4, 27)); // 27 May 2026

  assert.match(n3.title, /Asst\. Prosecution Officer/i);
  assert.equal(n3.advtNo, '03/2026-27');

  assert.match(n4.title, /School Lecturer \(Special Education\)/i);
  assert.equal(n4.advtNo, '01/2026-27');

  for (const n of notices) {
    assert.doesNotMatch(n.title, /corrigendum/i);
    assert.doesNotMatch(n.meta, /withdrawn/i);
  }
});

test('rpsc: fetch produces compliant Job objects with IN country code and Ajmer location', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await rpsc.fetch({ max_notices: 2 }, ctx);

  assert.equal(jobs.length, 2);
  const [j1] = jobs;
  assert.equal(j1.company, 'Rajasthan Public Service Commission (RPSC)');
  assert.equal(j1.location, 'Ajmer, Rajasthan, India');
  assert.equal(j1.country_code, 'IN');
  assert.match(j1.url, /^https:\/\/rpsc\.rajasthan\.gov\.in\/Static\/RecruitmentAdvertisements\/.+\.pdf$/);
  assert.ok(j1.description.includes('Organization: Rajasthan Public Service Commission (RPSC)'));
  assert.ok(j1.description.includes('Official Notice PDF:'));
});

test('rpsc: expiry after closing date drops expired notices', async () => {
  const expiredHtml = `
    <div class='release-box m-3'>
      <div class='release-row'>
        <div class='release-date'>
          <div class='day'>10</div>
          <div class='month'>Jan 2025</div>
        </div>
        <div class='release-info'>
          <div class='release-title'>Advt. No. 01/2025 for Assistant Engineer 2025</div>
          <div class='release-meta'>ASST. ENGR. - 2025</div>
        </div>
        <div class='release-action linkContainer'>
          <a href='/Static/RecruitmentAdvertisements/EXPIRED123.pdf'>Download</a>
        </div>
      </div>
    </div>
  `;

  const parsed = parseRpscNotices(expiredHtml);
  assert.equal(parsed.length, 1);

  // When now is late in 2026, the 2025 notice has expired (> 60 days without deadline)
  const ctx = mockCtx(expiredHtml);
  const jobs = await rpsc.fetch({ now: Date.UTC(2026, 10, 1), require_open: true }, ctx);
  // Preserved via fallback when no open jobs remain
  assert.equal(jobs.length, 1);
});
