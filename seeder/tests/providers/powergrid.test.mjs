import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import powergrid, { parsePowergridNotices } from '../../sources/providers/powergrid.mjs';

const HTML = readFileSync(new URL('../fixtures/powergrid-job-opportunities.html', import.meta.url), 'utf8');
const LIST = 'https://www.powergrid.in/en/job-opportunities1';
const DAY = 86_400_000;

// Browser transport: the provider only accepts ctx.transport === 'browser' (bridge.mjs sets it).
function mockCtx(html = HTML, transport = 'browser') {
  const calls = [];
  return {
    transport,
    calls,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      return html;
    },
  };
}

test('powergrid: id and detect', () => {
  assert.equal(powergrid.id, 'powergrid');
  assert.ok(powergrid.detect({ provider: 'powergrid' })?.url);
  assert.ok(powergrid.detect({ careers_url: LIST })?.url);
  assert.ok(powergrid.detect({ careers_url: 'https://powergrid.in/en/job-opportunities1' })?.url);
  // The login portal is a different host and must not be claimed by this provider.
  assert.equal(powergrid.detect({ careers_url: 'https://careers.powergrid.in/recruitment-nextgen/h/login.aspx' }), null);
  assert.equal(powergrid.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(powergrid.detect(null), null);
});

test('powergrid: parses all 37 rows, two-date windows only, notice URLs on powergrid.in', () => {
  const notices = parsePowergridNotices(HTML);
  assert.equal(notices.length, 37);
  assert.equal(notices.filter((n) => n.closingAt !== undefined).length, 35, 'rows 36 and 37 read "Closed"');

  const first = notices[0];
  assert.equal(first.url, 'https://www.powergrid.in/en/job-opportunities/recruitment-trainee-engineer-electronics-powertel-through-gate-2026-advt-no');
  assert.equal(first.advt, 'CC/04/2026');
  assert.equal(first.postedAt, Date.UTC(2026, 10, 13));
  assert.equal(first.closingAt, Date.UTC(2026, 10, 27));

  for (const n of notices) {
    assert.ok(n.url.startsWith('https://www.powergrid.in/en/job-opportunities/'), n.url);
  }
  assert.equal(new Set(notices.map((n) => n.url)).size, notices.length, 'one entry per notice URL');
});

test('powergrid: duplicate rows in one listing are kept once', () => {
  assert.equal(parsePowergridNotices(HTML + HTML).length, 37);
});

test('powergrid: parse handles empty and malformed input', () => {
  assert.deepEqual(parsePowergridNotices(''), []);
  assert.deepEqual(parsePowergridNotices(null), []);
  assert.deepEqual(parsePowergridNotices('<div>no table</div>'), []);
});

test('powergrid: fetch returns the open notices at a given time, with registration fields', async () => {
  const ctx = mockCtx();
  const jobs = await powergrid.fetch({ now: Date.UTC(2026, 10, 18, 6) }, ctx);

  assert.deepEqual(ctx.calls, [LIST], 'one listing request per run; no notice pages');
  assert.equal(jobs.length, 3, 'rows 1, 2 and 7 are open on 18 Nov 2026');
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'Power Grid Corporation of India Limited (POWERGRID)');
    assert.equal(j.location, 'India');
    assert.match(j.url, /^https:\/\/www\.powergrid\.in\/en\/job-opportunities\//);
    assert.ok(j.description.includes(`Official Notice: ${j.url}`));
    assert.doesNotMatch(j.description, /careers\.powergrid\.in/);
  }
  const row7 = jobs.find((j) => j.url.endsWith('recruitment-engineer-trainees-2026-through-gate-2026-advt-no-cc042025-dated'));
  assert.ok(row7, 'row 7 closes 18 Nov and is still listed on that day');
  assert.equal(row7.closingAt, Date.UTC(2026, 10, 18));
});

test('powergrid: a notice drops off the day after its closing date', async () => {
  // Row 1 closes 27 Nov 2026. Still open on 27 Nov, gone from 28 Nov 00:00 UTC onward.
  const onClosingDay = await powergrid.fetch({ now: Date.UTC(2026, 10, 27, 23) }, mockCtx());
  assert.ok(onClosingDay.some((j) => j.url.includes('recruitment-trainee-engineer-electronics-powertel-through-gate-2026')));

  const afterWindow = await powergrid.fetch({ now: Date.UTC(2026, 10, 28) }, mockCtx());
  assert.ok(!afterWindow.some((j) => j.url.includes('recruitment-trainee-engineer-electronics-powertel-through-gate-2026')));
  assert.equal(afterWindow.length, 1, 'only row 2 (window to 30 Apr 2027) stays open');
  assert.equal(afterWindow[0].closingAt, Date.UTC(2027, 3, 30));
});

test('powergrid: nothing open after the last window closes', async () => {
  const jobs = await powergrid.fetch({ now: Date.UTC(2027, 4, 1) }, mockCtx());
  assert.equal(jobs.length, 0);
});

test('powergrid: max_notices caps the open list', async () => {
  const jobs = await powergrid.fetch({ now: Date.UTC(2026, 10, 18, 6), max_notices: 1 }, mockCtx());
  assert.equal(jobs.length, 1);
});

test('powergrid: refuses a non-browser ctx instead of returning an empty board', async () => {
  await assert.rejects(
    powergrid.fetch({ now: Date.UTC(2026, 10, 18) }, mockCtx(HTML, 'http')),
    /transport.*browser/,
  );
});
