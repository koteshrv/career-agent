import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import microsoft, {
  buildSearchUrl,
  buildJobUrl,
  formatLocations,
  epochSecondsToMs,
  parseMicrosoftResponse,
  PAGE_SIZE,
} from '../../sources/providers/microsoft.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.join(__dirname, '../fixtures/providers/microsoft-search.json');
const realSearchFixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

const mockRow = (id, over = {}) => ({
  id,
  name: `Software Engineer ${id}`,
  locations: ['Redmond, WA, US', 'Multiple Locations'],
  standardizedLocations: ['Redmond, WA, US', 'US'],
  postedTs: 1_700_000_000,
  creationTs: 1_600_000_000,
  workLocationOption: 'hybrid',
  atsJobId: `MS-${id}`,
  positionUrl: `/careers/job/${id}`,
  ...over,
});

const mockPage = (rows, count) => ({
  status: 200,
  error: { message: '', body: '' },
  data: { positions: rows, count },
});

const generateRows = (from, n, make = mockRow) =>
  Array.from({ length: n }, (_, i) => make(from + i));

function mockCtx(replies, { cookies = ['_vs=abc; Domain=microsoft.com; Secure', '_vscid=1; Path=/'] } = {}) {
  const calls = [];
  const sleeps = [];
  const take = (url, opts) => {
    calls.push({ url, opts });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return {
    calls,
    sleeps,
    sleep: async (ms) => { sleeps.push(ms); },
    fetchResponse: async (url, opts) => {
      const payload = take(url, opts);
      return new Response(JSON.stringify(payload), {
        headers: cookies.map((c) => ['set-cookie', c]),
      });
    },
  };
}

const ENTRY = {
  name: 'Microsoft',
  careers_url: 'https://apply.careers.microsoft.com/careers',
  provider: 'microsoft',
};

test('detect: matches provider: microsoft or Microsoft careers URLs', () => {
  assert.ok(microsoft.detect({ provider: 'microsoft' }));
  assert.ok(microsoft.detect({ careers_url: 'https://apply.careers.microsoft.com/careers' }));
  assert.ok(microsoft.detect({ careers_url: 'https://careers.microsoft.com/v2/global/en/home.html' }));
  assert.ok(microsoft.detect({ name: 'Microsoft' }));
  assert.equal(microsoft.detect({ name: 'Google', careers_url: 'https://careers.google.com' }), null);
});

test('buildSearchUrl & buildJobUrl & formatLocations', () => {
  assert.equal(
    buildSearchUrl(20, 'India', 'microsoft.com'),
    'https://apply.careers.microsoft.com/api/pcsx/search?domain=microsoft.com&query=&location=India&start=20&sort_by=timestamp',
  );
  assert.equal(
    buildJobUrl('12345'),
    'https://apply.careers.microsoft.com/careers/job/12345',
  );
  assert.equal(
    formatLocations(['US, WA, Redmond', 'US, WA, Redmond', 'Remote']),
    'US, WA, Redmond · Remote',
  );
  assert.equal(epochSecondsToMs(1700000000), 1700000000000);
  assert.equal(epochSecondsToMs(null), undefined);
});

test('parseMicrosoftResponse: parses real saved search fixture correctly', () => {
  const jobs = parseMicrosoftResponse(realSearchFixture, 'https://apply.careers.microsoft.com', 'Microsoft');
  assert.equal(jobs.length, realSearchFixture.data.positions.length);
  assert.ok(jobs.length > 0);

  const first = jobs[0];
  assert.ok(first.title);
  assert.ok(first.url.startsWith('https://apply.careers.microsoft.com/careers/job/'));
  assert.equal(first.apply_url, first.url);
  assert.equal(first.company, 'Microsoft');
  assert.ok(typeof first.postedAt === 'number');
  assert.ok(first.id);
});

test('parseMicrosoftResponse: defensive against missing fields, malformed URLs, nulls', () => {
  assert.deepEqual(parseMicrosoftResponse(null), []);
  assert.deepEqual(parseMicrosoftResponse({}), []);
  assert.deepEqual(parseMicrosoftResponse({ data: null }), []);
  assert.deepEqual(parseMicrosoftResponse({ data: { positions: 'invalid' } }), []);

  const malformed = mockPage([
    null,
    mockRow(1, { name: '  ' }), // empty title
    mockRow(2, { id: null }), // missing id
    mockRow(3, { positionUrl: '//evil.com/phish', postedTs: null, creationTs: null }),
    mockRow(4, { workLocationOption: null }),
  ], 5);

  const jobs = parseMicrosoftResponse(malformed, 'https://apply.careers.microsoft.com', 'Microsoft');
  assert.equal(jobs.length, 2); // only row 3 (falls back to safe url) and row 4
  assert.equal(jobs[0].url, 'https://apply.careers.microsoft.com/careers/job/3');
  assert.equal(jobs[1].title, 'Software Engineer 4');
});

test('fetch: pages with visitor cookies, 2 workers, and stops at total count', async () => {
  const total = 25;
  const ctx = mockCtx([
    mockPage(generateRows(1, 10), total),
    mockPage(generateRows(11, 10), total),
    mockPage(generateRows(21, 5), total),
  ]);

  const jobs = await microsoft.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 25);
  assert.equal(ctx.calls.length, 3);

  // Cookie from page 0 was passed to subsequent requests
  assert.equal(ctx.calls[0].opts.headers.Cookie, undefined);
  assert.equal(ctx.calls[1].opts.headers.Cookie, '_vs=abc; _vscid=1');
  assert.equal(ctx.calls[2].opts.headers.Cookie, '_vs=abc; _vscid=1');

  // Verify starts requested
  const starts = ctx.calls.map((c) => Number(new URL(c.url).searchParams.get('start'))).sort((a, b) => a - b);
  assert.deepEqual(starts, [0, 10, 20]);
});

test('fetch: max_pages bounds the pagination loop', async () => {
  const total = 500;
  const ctx = mockCtx([
    mockPage(generateRows(1, 10), total),
    mockPage(generateRows(11, 10), total),
    mockPage(generateRows(21, 10), total),
  ]);

  const jobs = await microsoft.fetch({ ...ENTRY, max_pages: 2 }, ctx);
  assert.equal(jobs.length, 20);
  assert.equal(ctx.calls.length, 2);
});

test('fetch: retries on 429 Too Many Requests', async () => {
  const rateLimitErr = Object.assign(new Error('HTTP 429 Too Many Requests'), { status: 429 });
  const ctx = mockCtx([
    mockPage(generateRows(1, 10), 20),
    rateLimitErr, // first attempt for page 1 fails with 429
    mockPage(generateRows(11, 10), 20),
  ]);

  const jobs = await microsoft.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 20);
  assert.equal(ctx.calls.length, 3);
});
