import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import nabard, { parseNabardNotices, resolveNabardLocation, parseNabardDate } from '../../sources/providers/nabard.mjs';

const HTML = readFileSync(new URL('../fixtures/nabard-careers.html', import.meta.url), 'utf8');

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

test('nabard: id and detect', () => {
  assert.equal(nabard.id, 'nabard');
  assert.ok(nabard.detect({ provider: 'nabard' })?.url);
  assert.ok(nabard.detect({ provider: 'nabard-notices' })?.url);
  assert.ok(nabard.detect({ careers_url: 'https://www.nabard.org/careers-notices1.aspx?cid=693&id=26' })?.url);
  assert.ok(nabard.detect({ url: 'https://www.nabard.org' })?.url);
  assert.equal(nabard.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(nabard.detect(null), null);
});

test('nabard: location resolution parses regional offices and defaults to Mumbai head office', () => {
  assert.equal(
    resolveNabardLocation('Engagement of Bank’s Medical Officer (BMO) on contract basis for NABARD, Jharkhand Regional Office'),
    'Jharkhand, India'
  );
  assert.equal(
    resolveNabardLocation('Engagement of Bank’s Medical Officer (BMO) on contract basis for NABARD, Karnataka Regional Office'),
    'Karnataka, India'
  );
  assert.equal(
    resolveNabardLocation('Invitation of Application for contractual engagement of Cooperative Development Officers at C-PEC, BIRD, Lucknow'),
    'Lucknow, India'
  );
  assert.equal(
    resolveNabardLocation('Recruitment of Specialists on contract - 2026-27 - CISO & DoS-CSITE'),
    'Mumbai, India'
  );
});

test('nabard: parse date extracts dates from titles and filenames', () => {
  assert.equal(
    parseNabardDate('Advertisement No.06 dated 05.02.2025 on contract', 'notice.pdf'),
    Date.UTC(2025, 1, 5)
  );
  assert.equal(
    parseNabardDate('Recruitment notice', '0404254741notification for extension20250404_10305096.pdf'),
    Date.UTC(2025, 3, 4)
  );
  assert.equal(
    parseNabardDate('Generic advertisement', 'sample.pdf'),
    undefined
  );
});

test('nabard: parse notices filters out non-openings (results, shortlists, cut-offs) and extracts valid notices', () => {
  const notices = parseNabardNotices(HTML);
  assert.ok(notices.length >= 30, `Expected >= 30 recruitment notices, got ${notices.length}`);

  // First notice
  const n1 = notices[0];
  assert.match(n1.title, /Recruitment of Specialists on contract - 2026-27 - CISO & DoS-CSITE/);
  assert.equal(n1.pdfUrl, 'https://www.nabard.org/auth/writereaddata/CareerNotices/120281697Notification.pdf');

  // Notice with application link
  const nWithApply = notices.find((n) => n.applyUrl);
  assert.ok(nWithApply, 'Expected at least one notice with an external apply URL');
  assert.match(nWithApply.applyUrl, /^https:\/\/(?:ibpsreg\.ibps\.in|.*nabard.*)/);

  // Verify non-openings like results and cutoffs are filtered out
  for (const n of notices) {
    assert.doesNotMatch(n.title, /\b(?:Individual Scorecard|Mains Examination Cut-off|Result for the post|List of Selected)\b/i);
  }
});

test('nabard: parse notices handles empty or malformed HTML', () => {
  assert.deepEqual(parseNabardNotices(''), []);
  assert.deepEqual(parseNabardNotices('<div>No rows here</div>'), []);
  assert.deepEqual(parseNabardNotices(null), []);
});

test('nabard: fetch returns normalized jobs with company, location, country_code and description', async () => {
  const ctx = mockCtx(HTML, 1);
  const jobs = await nabard.fetch({ max_notices: 2, all_notices: true }, ctx);

  assert.equal(jobs.length, 2);
  const j1 = jobs[0];
  assert.equal(j1.company, 'National Bank for Agriculture and Rural Development (NABARD)');
  assert.equal(j1.country_code, 'IN');
  assert.equal(j1.location, 'Mumbai, India');
  assert.match(j1.url, /^https:\/\/www\.nabard\.org\/auth\/writereaddata\/CareerNotices\/.+\.pdf$/);
  assert.ok(j1.description.includes('Organization: National Bank for Agriculture and Rural Development (NABARD)'));
  assert.ok(j1.description.includes('Official Notice PDF:'));
});

test('nabard: fetch expires notices past their closing date', async (t) => {
  // Test with custom HTML containing an expired notice
  const expiredHtml = `
    <div class="career_row">
      <div class="career_title">Recruitment of Specialist - dated 01.01.2024</div>
      <a class="pdf-link" href="/auth/writereaddata/CareerNotices/expired.pdf">Notice</a>
    </div>
  `;
  // Mock time in 2026 (well after 60-day window from 01.01.2024)
  const now = Date.UTC(2026, 5, 1);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(expiredHtml, 1);
  const jobs = await nabard.fetch({ max_notices: 5 }, ctx);
  assert.equal(jobs.length, 0, 'Past notice must expire');
});
