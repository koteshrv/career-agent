import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ntpc, { parseNtpcNotices } from '../../sources/providers/ntpc-notices.mjs';

const HTML = readFileSync(new URL('../fixtures/ntpc-recruitment.html', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 10, 18, 12); // fixture captured 2026-11-18

function mockCtx(html, extra = {}) {
  const calls = [];
  return {
    calls,
    now: NOW,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return html;
    },
    ...extra,
  };
}

test('ntpc-notices: id and detect', () => {
  assert.equal(ntpc.id, 'ntpc-notices');
  assert.ok(ntpc.detect({ provider: 'ntpc-notices' })?.url);
  assert.ok(ntpc.detect({ careers_url: 'https://careers.ntpc.co.in/recruitment/' })?.url);
  assert.equal(ntpc.detect({ careers_url: 'https://ntpc.co.in' }), null);
  assert.equal(ntpc.detect(null), null);
});

test('ntpc-notices: parses every card, skips results, shortlists and syllabi', () => {
  const all = parseNtpcNotices(HTML);
  assert.equal(all.length, 114);
  assert.ok(all.every((n) => n.id.startsWith('ntpc-') && n.url.startsWith('https://careers.ntpc.co.in/recruitment/')));
  assert.ok(!all.some((n) => /result|shortlist|syllabus/i.test(n.title)));
  assert.ok(!all.some((n) => /login/i.test(n.url)));
});

test('ntpc-notices: open notices at the fixed clock, with dates and advert keys', () => {
  const open = parseNtpcNotices(HTML).filter((n) => n.closingAt === undefined || n.closingAt + 86_400_000 > NOW);
  const byAdvt = Object.fromEntries(open.filter((n) => n.advt).map((n) => [n.advt, n]));

  const a17 = byAdvt['17/26'];
  assert.equal(a17.title, 'Recruitment of experienced professional, Advt.17/26');
  assert.equal(a17.postedAt, Date.UTC(2026, 10, 13));
  assert.equal(a17.closingAt, Date.UTC(2026, 10, 27));
  assert.equal(a17.url, 'https://careers.ntpc.co.in/recruitment/?advt=17-26');

  const a16 = byAdvt['16/26'];
  assert.equal(a16.closingAt, Date.UTC(2026, 10, 20));
  assert.match(a16.title, /^Recruitment of Senior level experienced professional/);
});

test('ntpc-notices: a notice with no end date stays open for 6 months from posting', () => {
  const eet = parseNtpcNotices(HTML).find((n) => /Engineering Executive Trainees-2027/.test(n.title));
  assert.ok(eet, 'EET-2027 card present');
  assert.equal(eet.closingAt, undefined);
  assert.equal(eet.postedAt, Date.UTC(2026, 7, 14));
  // Still open at the fixed clock (posted 14 Aug 2026, window runs to Feb 2027).
  assert.ok(NOW - eet.postedAt < 180 * 86_400_000);
});

test('ntpc-notices: fetch returns only open notices, IN jobs, official listing links', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await ntpc.fetch({ name: 'NTPC Limited', max_notices: 50 }, ctx);
  assert.equal(jobs.length, 3);
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'NTPC Limited');
    assert.match(j.url, /^https:\/\/careers\.ntpc\.co\.in\/recruitment\/\?/);
    assert.ok(j.description.includes('Official listing: https://careers.ntpc.co.in/recruitment/'));
  }
  assert.equal(ctx.calls.length, 1, 'one listing request per run');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('ntpc-notices: expired closing date is dropped at a later clock', async () => {
  const later = Date.UTC(2026, 10, 30);
  const jobs = await ntpc.fetch({ name: 'NTPC Limited' }, mockCtx(HTML, { now: later }));
  assert.ok(!jobs.some((j) => /Advt\.17\/26/.test(j.title)));
  assert.ok(!jobs.some((j) => /Advt\.16\/26/.test(j.title)));
});

test('ntpc-notices: probe mode caps results to 3', async () => {
  const jobs = await ntpc.fetch({ max_notices: 50 }, mockCtx(HTML, { maxPages: 1 }));
  assert.ok(jobs.length <= 3);
});

test('ntpc-notices: empty or unrelated body returns []', async () => {
  assert.deepEqual(parseNtpcNotices(''), []);
  assert.deepEqual(parseNtpcNotices('<html><body>nothing</body></html>'), []);
  assert.deepEqual(await ntpc.fetch({}, mockCtx('<html></html>')), []);
});
