import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import bpcl, { parseBpclTable, resolveBpclLocation, slugify } from '../../sources/providers/bpcl.mjs';

const HTML = readFileSync(new URL('../fixtures/bpcl-job-openings.html', import.meta.url), 'utf8');

function mockCtx(html) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
  };
}

test('bpcl: id and detect', () => {
  assert.equal(bpcl.id, 'bpcl');
  assert.ok(bpcl.detect({ provider: 'bpcl' })?.url);
  assert.ok(bpcl.detect({ provider: 'bpcl-notices' })?.url);
  assert.ok(bpcl.detect({ careers_url: 'https://bharatpetroleum.in/Careers/Job-Openings' })?.url);
  assert.ok(bpcl.detect({ careers_url: 'https://www.bharatpetroleum.in/careers/job-openings' })?.url);
  assert.equal(bpcl.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(bpcl.detect(null), null);
});

test('bpcl: slugify and resolveBpclLocation', () => {
  assert.equal(slugify('Associate Executive (Engineering)'), 'associate-executive-engineering');
  assert.equal(slugify('Process Operator / Operator (Chemical)'), 'process-operator-operator-chemical');

  assert.equal(resolveBpclLocation('Recruitment in Kochi Refinery'), 'Kochi, Kerala');
  assert.equal(resolveBpclLocation('Mumbai Refinery Operations'), 'Mumbai, Maharashtra');
  assert.equal(resolveBpclLocation('Bina Refinery Project'), 'Bina, Madhya Pradesh');
  assert.equal(resolveBpclLocation('Corporate Office'), 'India');
});

test('bpcl: parseBpclTable extracts enumerated posts, dates and PDF links', () => {
  const notices = parseBpclTable(HTML);
  assert.equal(notices.length, 4);

  // Row 1: PwBD Drive with 4 enumerated posts
  const n1 = notices[0];
  assert.equal(n1.no, '1');
  assert.equal(n1.driveTitle, 'Special Recruitment Drive for PwBD candidates');
  assert.equal(n1.enumeratedPosts.length, 4);
  assert.equal(n1.enumeratedPosts[0].title, 'Associate Executive (Engineering)');
  assert.equal(n1.enumeratedPosts[1].title, 'Junior Executive (Accounts)');
  assert.equal(n1.pdfUrl, 'https://www.bharatpetroleum.in/images/files/BPCL-SRD-Entry-Level-Advertisement.pdf');
  assert.equal(n1.applyUrl, 'https://ibpsreg.ibps.in/bpcljul26/');
  assert.equal(n1.closingAt, Date.UTC(2026, 10, 29)); // 29.11.2026

  // Row 2: Date in cell had HTML comment <!-- <p>13.08.2026</p> -->.
  // Must correctly parse the active date 19.08.2026.
  const n2 = notices[1];
  assert.equal(n2.closingAt, Date.UTC(2026, 7, 19)); // 19.08.2026
  assert.match(n2.pdfUrl, /BPCL-KR-and-MR-NON-MGMT-RECT-NOTIFICATION-july-26\.pdf/);

  // Row 3: Single post notice (Director Refineries)
  const n3 = notices[2];
  assert.equal(n3.enumeratedPosts.length, 0);
  assert.match(n3.driveTitle, /Advertisement for the post of Director \(Refineries\)/);
  assert.equal(n3.closingAt, Date.UTC(2026, 5, 22)); // 22.06.2026
});

test('bpcl: fetch emits individual jobs for enumerated posts with country_code and stable URLs', async (t) => {
  // Set current time to Nov 15, 2026: Row 1 (closing 29.11.2026) is still open.
  const now = Date.UTC(2026, 10, 15);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(HTML);
  const jobs = await bpcl.fetch({ name: 'Bharat Petroleum', all_posts: true }, ctx);

  // Row 1 has 4 enumerated posts, all open
  assert.equal(jobs.length, 4);

  const [j1, j2] = jobs;
  assert.equal(j1.title, 'Associate Executive (Engineering) - Special Recruitment Drive for PwBD candidates');
  assert.equal(j1.url, 'https://www.bharatpetroleum.in/images/files/BPCL-SRD-Entry-Level-Advertisement.pdf?post=associate-executive-engineering');
  assert.equal(j1.company, 'Bharat Petroleum');
  assert.equal(j1.country_code, 'IN');
  assert.equal(j1.location, 'India');
  assert.equal(j1.closingAt, Date.UTC(2026, 10, 29));
  assert.ok(j1.description.includes('Online Application Portal: https://ibpsreg.ibps.in/bpcljul26/'));

  assert.equal(j2.title, 'Junior Executive (Accounts) - Special Recruitment Drive for PwBD candidates');
  assert.equal(j2.url, 'https://www.bharatpetroleum.in/images/files/BPCL-SRD-Entry-Level-Advertisement.pdf?post=junior-executive-accounts');
});

test('bpcl: tech filter applies to enumerated posts', async (t) => {
  const now = Date.UTC(2026, 10, 15);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(HTML);
  // Default filter (without all_posts: true): only tech-relevant posts pass
  const jobs = await bpcl.fetch({ name: 'Bharat Petroleum' }, ctx);

  // Associate Executive (Engineering) matches tech regex;
  // Accounts, Hindi and Quality Assurance do not.
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].title, /Engineering/);
});
