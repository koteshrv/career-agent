import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeCsvCell,
  neutralizeFormula,
  unneutralizeFormula,
  applicationsToCsv,
  parseCsv,
  detectSource,
  guessColumnMapping,
  mapStage,
  normalizeCompany,
  normalizeTitle,
  normalizeUrl,
  makeDedupeKey,
  parseDateLeniently,
  validateImportLimits,
  analyzeImportData,
  parseJsonImport,
  MAX_IMPORT_ROWS,
  MAX_FILE_BYTES,
} from '../src/lib/trackerIo.ts';
import { safeHttpUrl } from '../src/lib/utils.ts';
import type { TrackedApplication } from '../src/types/tracker.ts';

// ---------------------------------------------------------------- CSV Escaping & Formula Neutralizing

test('formula neutralizing prefixes unsafe start characters with single quote', () => {
  assert.equal(neutralizeFormula('=cmd|/C calc'), "'=cmd|/C calc");
  assert.equal(neutralizeFormula('+123456789'), "'+123456789");
  assert.equal(neutralizeFormula('-500'), "'-500");
  assert.equal(neutralizeFormula('@SUM(A1:A5)'), "'@SUM(A1:A5)");
  assert.equal(neutralizeFormula('Normal text'), 'Normal text');
  assert.equal(neutralizeFormula(''), '');
  // Do not double-prefix
  assert.equal(neutralizeFormula("'=already"), "'=already");
});

test('unneutralizeFormula removes single quote only when preceding formula characters', () => {
  assert.equal(unneutralizeFormula("'=cmd"), '=cmd');
  assert.equal(unneutralizeFormula("'+123"), '+123');
  assert.equal(unneutralizeFormula("'-500"), '-500');
  assert.equal(unneutralizeFormula("'@SUM"), '@SUM');
  assert.equal(unneutralizeFormula("'hello"), "'hello");
  assert.equal(unneutralizeFormula('hello'), 'hello');
});

test('escapeCsvCell wraps in quotes if cell contains comma, quote, or newline', () => {
  assert.equal(escapeCsvCell('Simple'), 'Simple');
  assert.equal(escapeCsvCell('Hello, World'), '"Hello, World"');
  assert.equal(escapeCsvCell('Said "Hello"'), '"Said ""Hello"""');
  assert.equal(escapeCsvCell("Line 1\nLine 2"), '"Line 1\nLine 2"');
  assert.equal(escapeCsvCell('=1+1'), "'=1+1");
  assert.equal(escapeCsvCell('="hello, world"'), '"\'=""hello, world"""');
  assert.equal(escapeCsvCell(123), '123');
  assert.equal(escapeCsvCell(null), '');
  assert.equal(escapeCsvCell(undefined), '');
});

test('CSV parser correctly round-trips complex rows with quotes, commas, newlines, and UTF-8 BOM', () => {
  const sampleApps: TrackedApplication[] = [
    {
      id: 'app_1',
      company: 'Acme, Inc.',
      title: 'Senior "Lead" Engineer',
      status: 'APPLIED',
      appliedDate: '2026-10-15T00:00:00.000Z',
      url: 'https://example.com/job/1',
      location: 'Bengaluru, India',
      salary: '₹25–30 LPA',
      notes: "First note\nSecond note with a, comma and \"quotes\"",
      updatedAt: '2026-10-16T00:00:00.000Z',
    },
    {
      id: 'app_2',
      company: 'Formula Corp',
      title: '=HYPERLINK("http://evil.com")',
      status: 'OFFER',
      appliedDate: '2026-10-20T00:00:00.000Z',
      url: 'https://example.com/job/2',
      location: 'Remote',
      salary: '$150k',
      notes: '- Bullet point 1\n+ Plus note',
      updatedAt: '2026-10-21T00:00:00.000Z',
    },
  ];

  const evaluations = {
    app_1: { score: 4.5 }, // 90%
  };

  const csv = applicationsToCsv(sampleApps, evaluations);

  // Check UTF-8 BOM
  assert.equal(csv.charCodeAt(0), 0xfeff, 'CSV must start with UTF-8 BOM');

  const rows = parseCsv(csv);
  assert.equal(rows.length, 3, 'Header + 2 data rows');
  assert.deepEqual(rows[0], [
    'Company',
    'Title',
    'Stage',
    'Applied Date',
    'URL',
    'Location',
    'Salary',
    'Notes',
    'Match Score',
    'Last Updated',
  ]);

  // First app
  assert.equal(rows[1][0], 'Acme, Inc.');
  assert.equal(rows[1][1], 'Senior "Lead" Engineer');
  assert.equal(rows[1][2], 'Applied');
  assert.equal(rows[1][3], '2026-10-15');
  assert.equal(rows[1][4], 'https://example.com/job/1');
  assert.equal(rows[1][5], 'Bengaluru, India');
  assert.equal(rows[1][6], '₹25–30 LPA');
  assert.equal(rows[1][7], "First note\nSecond note with a, comma and \"quotes\"");
  assert.equal(rows[1][8], '90');

  // Second app: formula unneutralized back to raw text
  assert.equal(rows[2][0], 'Formula Corp');
  assert.equal(rows[2][1], '=HYPERLINK("http://evil.com")');
  assert.equal(rows[2][2], 'Offer');
  assert.equal(rows[2][7], '- Bullet point 1\n+ Plus note');
});

// ---------------------------------------------------------------- Source Detection

test('detectSource identifies CareerAgent export', () => {
  const headers = [
    'Company',
    'Title',
    'Stage',
    'Applied Date',
    'URL',
    'Location',
    'Salary',
    'Notes',
    'Match Score',
    'Last Updated',
  ];
  assert.equal(detectSource(headers), 'careeragent');
});

test('detectSource identifies Teal export', () => {
  const tealHeaders1 = [
    'Job Title',
    'Company',
    'Stage',
    'Location',
    'Job Post URL',
    'Date Saved',
    'Compensation',
  ];
  assert.equal(detectSource(tealHeaders1), 'teal');

  const tealHeaders2 = ['Company Name', 'Job Title', 'Stage', 'Date Saved', 'Teal Checklist'];
  assert.equal(detectSource(tealHeaders2), 'teal');
});

test('detectSource identifies Huntr export', () => {
  const huntrHeaders = [
    'Title',
    'Company',
    'List',
    'URL',
    'Salary',
    'Location',
    'Date Added',
    'Application Date',
  ];
  assert.equal(detectSource(huntrHeaders), 'huntr');
});

test('detectSource identifies Simplify export', () => {
  const simplifyHeaders = ['Company', 'Position', 'Status', 'Date Applied', 'Link', 'Location'];
  assert.equal(detectSource(simplifyHeaders), 'simplify');
});

test('detectSource falls back to generic for unknown spreadsheets', () => {
  const genericHeaders = ['Employer', 'Role', 'Status', 'Date', 'Webpage'];
  assert.equal(detectSource(genericHeaders), 'generic');
});

// ---------------------------------------------------------------- Column Mapping

test('guessColumnMapping correctly maps headers for all sources', () => {
  // Teal mapping
  const tealHeaders = [
    'Job Title',
    'Company',
    'Stage',
    'Location',
    'Job Post URL',
    'Date Applied',
    'Compensation',
    'Notes',
  ];
  const tealMap = guessColumnMapping(tealHeaders, 'teal');
  assert.equal(tealMap.company, 'Company');
  assert.equal(tealMap.title, 'Job Title');
  assert.equal(tealMap.status, 'Stage');
  assert.equal(tealMap.appliedDate, 'Date Applied');
  assert.equal(tealMap.url, 'Job Post URL');
  assert.equal(tealMap.location, 'Location');
  assert.equal(tealMap.salary, 'Compensation');
  assert.equal(tealMap.notes, 'Notes');

  // Huntr mapping
  const huntrHeaders = ['Title', 'Company', 'List', 'URL', 'Location', 'Application Date'];
  const huntrMap = guessColumnMapping(huntrHeaders, 'huntr');
  assert.equal(huntrMap.company, 'Company');
  assert.equal(huntrMap.title, 'Title');
  assert.equal(huntrMap.status, 'List');
  assert.equal(huntrMap.appliedDate, 'Application Date');
  assert.equal(huntrMap.url, 'URL');

  // Simplify mapping
  const simplifyHeaders = ['Company', 'Position', 'Status', 'Date Applied', 'Link'];
  const simplifyMap = guessColumnMapping(simplifyHeaders, 'simplify');
  assert.equal(simplifyMap.company, 'Company');
  assert.equal(simplifyMap.title, 'Position');
  assert.equal(simplifyMap.status, 'Status');
  assert.equal(simplifyMap.appliedDate, 'Date Applied');
  assert.equal(simplifyMap.url, 'Link');

  // Generic fuzzy mapping
  const genericHeaders = ['Employer Name', 'Role', 'State', 'Applied', 'Job Link'];
  const genericMap = guessColumnMapping(genericHeaders, 'generic');
  assert.equal(genericMap.company, 'Employer Name');
  assert.equal(genericMap.title, 'Role');
  assert.equal(genericMap.status, 'State');
  assert.equal(genericMap.appliedDate, 'Applied');
  assert.equal(genericMap.url, 'Job Link');
});

// ---------------------------------------------------------------- Stage Mapping

test('mapStage maps diverse stages to CareerAgent pipeline stages', () => {
  // Saved / Wishlist
  assert.equal(mapStage('Wishlist'), 'SAVED');
  assert.equal(mapStage('wish list'), 'SAVED');
  assert.equal(mapStage('Saved'), 'SAVED');
  assert.equal(mapStage('Bookmarked'), 'SAVED');
  assert.equal(mapStage('To Apply'), 'SAVED');
  assert.equal(mapStage('Interested'), 'SAVED');

  // Applied
  assert.equal(mapStage('Applied'), 'APPLIED');
  assert.equal(mapStage('Application Submitted'), 'APPLIED');
  assert.equal(mapStage('Submitted'), 'APPLIED');
  assert.equal(mapStage('In Review'), 'APPLIED');
  assert.equal(mapStage('Under Review'), 'APPLIED');

  // Interviewing
  assert.equal(mapStage('Interview'), 'INTERVIEWING');
  assert.equal(mapStage('Interviewing'), 'INTERVIEWING');
  assert.equal(mapStage('Phone Screen'), 'INTERVIEWING');
  assert.equal(mapStage('Technical Screen'), 'INTERVIEWING');
  assert.equal(mapStage('Onsite Round'), 'INTERVIEWING');
  assert.equal(mapStage('Final Round Interview'), 'INTERVIEWING');
  assert.equal(mapStage('Coding Assessment'), 'INTERVIEWING');

  // Offer
  assert.equal(mapStage('Offer'), 'OFFER');
  assert.equal(mapStage('Offered'), 'OFFER');
  assert.equal(mapStage('Offer Received'), 'OFFER');
  assert.equal(mapStage('Accepted'), 'OFFER');

  // Archived / Rejected
  assert.equal(mapStage('Rejected'), 'ARCHIVED');
  assert.equal(mapStage('Declined'), 'ARCHIVED');
  assert.equal(mapStage('Not Selected'), 'ARCHIVED');
  assert.equal(mapStage('Passed'), 'ARCHIVED');
  assert.equal(mapStage('Archived'), 'ARCHIVED');
  assert.equal(mapStage('Withdrawn'), 'ARCHIVED');

  // Fallback
  assert.equal(mapStage(''), 'SAVED');
  assert.equal(mapStage(null), 'SAVED');
  assert.equal(mapStage('Unknown Random Stage'), 'SAVED');
});

// ---------------------------------------------------------------- Deduplication

test('normalization and deduplication on company + title + url', () => {
  assert.equal(normalizeCompany('  Google  LLC  '), 'google llc');
  assert.equal(normalizeTitle('Senior  Software   Engineer '), 'senior software engineer');
  assert.equal(normalizeUrl('https://WWW.Google.Com/jobs/123/'), 'google.com/jobs/123');
  assert.equal(normalizeUrl('http://google.com/jobs/123'), 'google.com/jobs/123');

  const key1 = makeDedupeKey('Google', 'Software Engineer', 'https://google.com/jobs/1/');
  const key2 = makeDedupeKey(' google ', 'Software  Engineer', 'http://www.google.com/jobs/1');
  assert.equal(key1, key2, 'Keys must normalize to identical dedupe string');

  const existing: TrackedApplication[] = [
    {
      id: 'app_1',
      company: 'Stripe',
      title: 'Backend Engineer',
      status: 'APPLIED',
      appliedDate: '2026-10-01',
      url: 'https://stripe.com/jobs/backend/',
      updatedAt: '2026-10-01',
    },
  ];

  const table = [
    ['Company', 'Title', 'URL'],
    ['stripe', 'backend engineer', 'http://www.stripe.com/jobs/backend'], // Duplicate of existing
    ['stripe', 'backend engineer', 'http://stripe.com/jobs/backend/'], // Duplicate within file
    ['Stripe', 'Frontend Engineer', 'https://stripe.com/jobs/frontend'], // New
    ['', 'No Company', ''], // Invalid row
  ];

  const analysis = analyzeImportData(table, existing);
  assert.equal(analysis.toAddCount, 1, 'Only Frontend Engineer should be added');
  assert.equal(analysis.duplicateCount, 2, '2 duplicates found');
  assert.equal(analysis.errorCount, 1, '1 error row (missing company)');
});

// ---------------------------------------------------------------- Date Parsing

test('parseDateLeniently handles ISO, slash ambiguity, Excel serials, and natural dates', () => {
  // ISO formats
  assert.equal(parseDateLeniently('2026-11-09'), '2026-11-09');
  assert.equal(parseDateLeniently('2026/11/09'), '2026-11-09');
  assert.equal(parseDateLeniently('2026-11-09T14:30:00.000Z'), '2026-11-09');

  // Unambiguous days > 12
  assert.equal(parseDateLeniently('25/08/2026'), '2026-08-25');
  assert.equal(parseDateLeniently('08/25/2026'), '2026-08-25');

  // Ambiguous with locale:
  // en-GB / en-IN (day-first)
  assert.equal(parseDateLeniently('05/06/2026', 'en-GB'), '2026-06-05');
  // en-US (month-first)
  assert.equal(parseDateLeniently('05/06/2026', 'en-US'), '2026-05-06');

  // Excel serial numbers
  // 44927 is 2023-01-01
  assert.equal(parseDateLeniently(44927), '2023-01-01');
  assert.equal(parseDateLeniently('44927'), '2023-01-01');

  // Natural dates
  assert.equal(parseDateLeniently('Nov 9, 2026'), '2026-11-09');

  // Invalid / empty
  assert.equal(parseDateLeniently(''), null);
  assert.equal(parseDateLeniently(null), null);
  assert.equal(parseDateLeniently('not-a-date'), null);
});

// ---------------------------------------------------------------- Limits

test('validateImportLimits enforces 5 MB file cap and 2,000 row cap', () => {
  assert.equal(validateImportLimits({ fileSize: 1024, rowCount: 100 }).valid, true);

  const fileOver = validateImportLimits({ fileSize: MAX_FILE_BYTES + 1 });
  assert.equal(fileOver.valid, false);
  assert.equal(fileOver.error, 'File exceeds the 5 MB limit.');

  const rowsOver = validateImportLimits({ rowCount: MAX_IMPORT_ROWS + 1 });
  assert.equal(rowsOver.valid, false);
  assert.equal(rowsOver.error, 'Imports are limited to 2,000 rows at a time.');
});

// ---------------------------------------------------------------- JSON Parser

test('parseJsonImport parses JSON arrays and wrapper objects', () => {
  const jsonArr = JSON.stringify([
    {
      company: 'Figma',
      title: 'Design Technologist',
      status: 'Saved',
      url: 'https://figma.com',
    },
  ]);
  const parsed1 = parseJsonImport(jsonArr);
  assert.equal(parsed1?.length, 1);
  assert.equal(parsed1?.[0].company, 'Figma');
  assert.equal(parsed1?.[0].title, 'Design Technologist');
  assert.equal(parsed1?.[0].status, 'SAVED');

  const jsonObj = JSON.stringify({
    applications: [
      {
        company: 'Linear',
        title: 'Full Stack Engineer',
        status: 'Interviewing',
      },
    ],
  });
  const parsed2 = parseJsonImport(jsonObj);
  assert.equal(parsed2?.length, 1);
  assert.equal(parsed2?.[0].company, 'Linear');
  assert.equal(parsed2?.[0].status, 'INTERVIEWING');

  assert.equal(parseJsonImport('invalid json'), null);
});

// ---------------------------------------------------------------- XLSX Round-trip

test('XLSX writer and parser correctly round-trips rows with formulas, formatting and special characters', async () => {
  const { exportApplicationsToXlsx, parseXlsxFile } = await import('../src/lib/xlsx.ts');

  const sampleApps: TrackedApplication[] = [
    {
      id: 'app_1',
      company: 'Datadog',
      title: 'Principal Software Engineer',
      status: 'SAVED',
      appliedDate: '2026-10-10T00:00:00.000Z',
      url: 'https://boards.greenhouse.io/datadog/123',
      location: 'New York, NY',
      salary: '$220k - $260k',
      notes: '=HYPERLINK("test") with formula injection check',
      updatedAt: '2026-10-11T00:00:00.000Z',
    },
    {
      id: 'app_2',
      company: 'Google',
      title: 'Senior SWE',
      status: 'INTERVIEWING',
      appliedDate: '2026-10-12T00:00:00.000Z',
      url: 'https://careers.google.com/jobs/456',
      location: 'Mountain View, CA',
      salary: '$300k',
      notes: 'Round 1 technical scheduled',
      updatedAt: '2026-10-13T00:00:00.000Z',
    },
  ];

  const blob = await exportApplicationsToXlsx(sampleApps, { app_2: { score: 4.8 } });
  const arrayBuffer = await blob.arrayBuffer();
  const rows = await parseXlsxFile(new Uint8Array(arrayBuffer));

  assert.equal(rows.length, 3, 'Header + 2 data rows');
  assert.deepEqual(rows[0], [
    'Company',
    'Title',
    'Stage',
    'Applied Date',
    'URL',
    'Location',
    'Salary',
    'Notes',
    'Match Score',
    'Last Updated',
  ]);

  // App 1
  assert.equal(rows[1][0], 'Datadog');
  assert.equal(rows[1][1], 'Principal Software Engineer');
  assert.equal(rows[1][2], 'Saved');
  assert.equal(rows[1][3], '2026-10-10');
  assert.equal(rows[1][4], 'https://boards.greenhouse.io/datadog/123');
  assert.equal(rows[1][5], 'New York, NY');
  assert.equal(rows[1][6], '$220k - $260k');
  // Formula unneutralized back to raw text
  assert.equal(rows[1][7], '=HYPERLINK("test") with formula injection check');

  // App 2
  assert.equal(rows[2][0], 'Google');
  assert.equal(rows[2][1], 'Senior SWE');
  assert.equal(rows[2][2], 'Interviewing');
  assert.equal(rows[2][8], '96'); // 4.8 * 20
});

// ---------------------------------------------------------------- untrusted URLs

test('safeHttpUrl keeps http and https only', () => {
  assert.equal(safeHttpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeHttpUrl('  HTTP://example.com  '), 'HTTP://example.com');
  for (const bad of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', '\tdata:text/html,x', 'vbscript:x', 'file:///etc/passwd', '//evil.com', 'example.com', '', 42, null, undefined]) {
    assert.equal(safeHttpUrl(bad), undefined, String(bad));
  }
});

test('imports drop unsafe posting URLs', () => {
  const csv = 'Company,Job Title,URL\nAcme,Dev,javascript:alert(1)\nBeta,Ops,  https://beta.com/j  \nGamma,QA,DATA:text/html,x\n';
  const parsed = parseCsv(csv);
  const a = analyzeImportData(parsed, []);
  const urls = a.rows.map((r) => r.url);
  assert.deepEqual(urls, [undefined, 'https://beta.com/j', undefined]);
  const json = JSON.stringify([{ company: 'A', title: 'B', url: 'javascript:1' }, { company: 'C', title: 'D', url: 'https://c.com' }]);
  const rows = parseJsonImport(json)!;
  assert.deepEqual(rows.map((r) => r.url), ['', 'https://c.com']);
});
