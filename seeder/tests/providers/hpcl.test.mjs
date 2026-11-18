import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import hpcl, { parseHpclNotices } from '../../sources/providers/hpcl.mjs';

const HTML = readFileSync(new URL('../fixtures/hpcl-job-openings.html', import.meta.url), 'utf8');
const TODAY = Date.UTC(2026, 10, 18); // fixture capture date

function mockCtx(html, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
    ...extra,
  };
}

test('hpcl: id and detect', () => {
  assert.equal(hpcl.id, 'hpcl');
  assert.ok(hpcl.detect({ provider: 'hpcl' })?.url);
  assert.ok(hpcl.detect({ careers_url: 'https://www.hindustanpetroleum.com/job-openings' })?.url);
  assert.equal(hpcl.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(hpcl.detect(null), null);
});

test('hpcl: parse yields one notice per campaign, skipping Documents and Job Updates Form', () => {
  const notices = parseHpclNotices(HTML);
  assert.equal(notices.length, 4);
  assert.deepEqual(notices.map((n) => n.title).sort(), [
    'Advertisement for the Selection for the post for Director (Marketing), HPCL, a scheduled \'A\' CPSE',
    'Engagement of Ex-Employees as TA Consultant for Visakh Refinery',
    'Engagement of HPCL Graduate Apprentice Trainees (2026-27) for Refineries Division',
    'Recruitment of Officers 2026-27',
  ].sort());
  const officers = notices.find((n) => n.title === 'Recruitment of Officers 2026-27');
  assert.equal(officers.postedAt, Date.UTC(2026, 6, 1));
  assert.equal(officers.closingAt, Date.UTC(2026, 6, 20));
  assert.equal(officers.url, 'https://www.hindustanpetroleum.com/documents/pdf/Officers%2026-27.pdf');
  assert.match(officers.applyLink, /^https:\/\/jobs\.hpcl\.co\.in\//);
});

test('hpcl: fetch fetches only the openings page; closed campaigns drop, open-while-listed ones stay', async () => {
  const ctx = mockCtx(HTML, { now: TODAY });
  const jobs = await hpcl.fetch({}, ctx);
  assert.deepEqual(ctx.calls.map((c) => c.url), ['https://www.hindustanpetroleum.com/job-openings']);
  assert.equal(jobs.length, 3);
  assert.ok(!jobs.some((j) => j.title === 'Recruitment of Officers 2026-27'));
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'Hindustan Petroleum Corporation Limited (HPCL)');
    assert.equal(j.location, 'India');
    assert.match(j.url, /^https:\/\/www\.hindustanpetroleum\.com\//);
  }
});

test('hpcl: closing date from the campaign text ends the notice the day after', async () => {
  const day = 86_400_000;
  const titles = async (now) => (await hpcl.fetch({}, mockCtx(HTML, { now }))).map((j) => j.title);
  assert.ok((await titles(Date.UTC(2026, 6, 10))).includes('Recruitment of Officers 2026-27'));
  assert.ok((await titles(Date.UTC(2026, 6, 21) - day / 2)).includes('Recruitment of Officers 2026-27'));
  assert.ok(!(await titles(Date.UTC(2026, 6, 22))).includes('Recruitment of Officers 2026-27'));
});
