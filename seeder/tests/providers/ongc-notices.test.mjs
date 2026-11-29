import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ongc, { parseOngcNotices } from '../../sources/providers/ongc-notices.mjs';

const HTML = readFileSync(new URL('../fixtures/ongc-recruitment-notice.html', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 10, 18, 12);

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

test('ongc-notices: id and detect', () => {
  assert.equal(ongc.id, 'ongc-notices');
  assert.ok(ongc.detect({ provider: 'ongc-notices' })?.url);
  assert.ok(ongc.detect({ careers_url: 'https://ongcindia.com/web/eng/career/recruitment-notice' })?.url);
  assert.equal(ongc.detect({ careers_url: 'https://ongcindia.com/' }), null);
  assert.equal(ongc.detect(null), null);
});

test('ongc-notices: parses the embedded accordion list, deduplicated, without results or call letters', () => {
  const all = parseOngcNotices(HTML);
  assert.equal(all.length, 414);
  assert.ok(!all.some((n) => /call letter|admit card|corrigendum|addendum|result/i.test(n.title)));
  assert.ok(all.every((n) => n.url.startsWith('https://ongcindia.com/')), 'own host only');
  assert.ok(!all.some((n) => /login|eapply|eapplication|eonlineapply|examfeedback/i.test(n.url)), 'third-party portals never used');
  assert.equal(new Set(all.map((n) => n.url)).size, all.length);
});

test('ongc-notices: PDF and detail-page links, dates from "d Mon, yyyy"', () => {
  const all = parseOngcNotices(HTML);
  const apprentice = all.find((n) => /apprentices under Apprentices Act/.test(n.title));
  assert.equal(apprentice.postedAt, Date.UTC(2026, 10, 2));
  assert.match(apprentice.url, /\/documents\/77751\/2660534\/Advertisement021126\.pdf\//);

  const detail = all.find((n) => /Geologists and Engineers at E1 Level/.test(n.title));
  assert.equal(detail.postedAt, Date.UTC(2026, 6, 16));
  assert.match(detail.url, /^https:\/\/ongcindia\.com\/web\/eng\/detail\?assetEntry=\d+/);
});

test('ongc-notices: fetch keeps notices posted within 6 months, IN jobs, no closing dates', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await ongc.fetch({ name: 'ONGC', max_notices: 50 }, ctx);
  assert.equal(jobs.length, 11);
  assert.ok(jobs.every((j) => j.postedAt >= Date.UTC(2026, 4, 18)));
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'ONGC');
    assert.equal(j.closingAt, undefined);
  }
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('ongc-notices: a notice older than 6 months is dropped at the fixed clock', async () => {
  // Posted 15 Apr 2026: outside the 180-day window on 18 Nov 2026.
  const jobs = await ongc.fetch({}, mockCtx(HTML));
  assert.ok(!jobs.some((j) => /LAQ\/RoU on contract basis/.test(j.title)));
});

test('ongc-notices: probe mode caps results to 3', async () => {
  const jobs = await ongc.fetch({ max_notices: 50 }, mockCtx(HTML, { maxPages: 1 }));
  assert.equal(jobs.length, 3);
});

test('ongc-notices: empty body returns []', async () => {
  assert.deepEqual(parseOngcNotices(''), []);
  assert.deepEqual(await ongc.fetch({}, mockCtx('<html></html>')), []);
});
