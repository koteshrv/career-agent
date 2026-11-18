import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import hpsc, { parseHpscNotices } from '../../sources/providers/hpsc.mjs';

const HTML = readFileSync(new URL('../fixtures/hpsc-instructions.html', import.meta.url), 'utf8');
const TODAY = Date.UTC(2026, 10, 18); // fixture capture date
const DAY = 86_400_000;

// Records every request. Any /Portals/ request is a robots.txt violation, so it fails the test outright.
function mockCtx(html, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      if (/\/Portals\//i.test(url)) throw new Error(`robots-disallowed fetch attempted: ${url}`);
      return html;
    },
    ...extra,
  };
}

test('hpsc: id and detect', () => {
  assert.equal(hpsc.id, 'hpsc');
  assert.ok(hpsc.detect({ provider: 'hpsc' })?.url);
  assert.ok(hpsc.detect({ careers_url: 'https://hpsc.gov.in/en-us/Instructions' })?.url);
  assert.equal(hpsc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(hpsc.detect(null), null);
});

test('hpsc: parse keeps open advertisements and announcements; drops closed, withdrawn, corrigendum and result rows; links PDFs without fetching them', () => {
  const notices = parseHpscNotices(HTML);
  assert.equal(notices.length, 11);
  for (const n of notices) {
    assert.match(n.url, /^https:\/\/hpsc\.gov\.in\//);
    assert.doesNotMatch(n.title, /corrigendum|results?|withdrawn|schedule|interview/i);
  }
  assert.ok(!notices.some((n) => n.postedAt === Date.UTC(2026, 8, 18))); // the 18.09.2026 FSO advert is closed
  assert.ok(!notices.some((n) => /Veterinary Surgeon/.test(n.title))); // 14.01.2026 "Withdrawn the requisition"
  const fso = notices.find((n) => /Announcement regarding online portal for Advt\. No\. 25 of 2026/.test(n.title));
  assert.equal(fso.postedAt, Date.UTC(2026, 9, 21));
  assert.equal(fso.url, 'https://hpsc.gov.in/Portals/0/Ann_Openlink_FSO_21_10_2026.pdf');
  // Announcements that are not closures stay: bifurcation, pay scale, appendix.
  assert.equal(notices.filter((n) => /bifurcation/i.test(n.title)).length, 4);
  assert.ok(notices.some((n) => /Pay Scale/.test(n.title)));
  assert.ok(notices.some((n) => /Appendix-B/.test(n.title)));
});

test('hpsc: fetch requests only the listing page and emits open notices with IN country code', async () => {
  const ctx = mockCtx(HTML, { now: TODAY });
  const jobs = await hpsc.fetch({}, ctx);
  assert.deepEqual(ctx.calls.map((c) => c.url), ['https://hpsc.gov.in/en-us/Instructions']);
  assert.equal(jobs.length, 2);
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'Haryana Public Service Commission (HPSC)');
    assert.equal(j.location, 'Haryana, India');
    assert.equal(j.closingAt, undefined);
    assert.match(j.id, /^hpsc-[0-9a-f]{16}$/);
  }
});

test('hpsc: announcements posted within 6 months are kept at an earlier clock', async () => {
  const titles = async (now) => (await hpsc.fetch({}, mockCtx(HTML, { now }))).map((j) => j.title);
  const t = await titles(Date.UTC(2026, 2, 1)); // 2026-03-01: bifurcation 09.04.2026 and the 12.02.2026 pay scale are in window
  assert.equal(t.length, 10);
  assert.ok(t.some((x) => /bifurcation of posts of Post Graduate Teachers/.test(x)));
  assert.ok(t.some((x) => /Pay Scale/.test(x)));
});

test('hpsc: expiry without a closing date -> open while listed, capped at 6 months from posted date', async () => {
  const titles = async (now) => (await hpsc.fetch({}, mockCtx(HTML, { now }))).map((j) => j.title);
  // AE (Civil) announcement dated 24.06.2026: 180-day cap ends 21.12.2026. FSO portal announcement 21.10.2026: ends 19.04.2027.
  assert.equal((await titles(Date.UTC(2026, 11, 1))).length, 2);
  assert.equal((await titles(Date.UTC(2026, 11, 25))).length, 1);
  assert.equal((await titles(Date.UTC(2027, 3, 1))).length, 1);
  assert.equal((await titles(Date.UTC(2027, 4, 1))).length, 0);
});
