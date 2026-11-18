import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import bhel, { parseBhelNotices } from '../../sources/providers/bhel-notices.mjs';

const HTML = readFileSync(new URL('../fixtures/bhel-index.html', import.meta.url), 'utf8');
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

test('bhel-notices: id and detect', () => {
  assert.equal(bhel.id, 'bhel-notices');
  assert.ok(bhel.detect({ provider: 'bhel-notices' })?.url);
  assert.ok(bhel.detect({ careers_url: 'https://careers.bhel.in/index.jsp' })?.url);
  assert.equal(bhel.detect({ careers_url: 'https://bhel.com' }), null);
  assert.equal(bhel.detect(null), null);
});

test('bhel-notices: parses live openings, skips commented-out sections and selected-candidate lists', () => {
  const notices = parseBhelNotices(HTML);
  assert.equal(notices.length, 14);
  assert.ok(!notices.some((n) => /Skill Test Result|Question Paper/i.test(n.title)), 'commented-out 2025 block ignored');
  assert.ok(!notices.some((n) => /Selected/i.test(n.url)), 'list of selected candidates skipped');
  assert.ok(!notices.some((n) => /digialm|login/i.test(n.url)), 'apply/login links never used');
  assert.ok(notices.every((n) => n.url.startsWith('https://careers.bhel.in/')), 'own host only');
});

test('bhel-notices: first notice keeps its heading and resolves the advertisement PDF', () => {
  const [first] = parseBhelNotices(HTML);
  assert.equal(first.title, 'Artisan Recruitment – 2027');
  assert.equal(first.url, 'https://careers.bhel.in/ar_2027/Artisan_Detailed%20AD.pdf');
  assert.ok(first.id.startsWith('bhel-'));
});

test('bhel-notices: heading without a PDF falls back to a unique listing URL', () => {
  const extension = parseBhelNotices(HTML).find((n) => /HPEP, Hyderabad - Extension/.test(n.title));
  assert.ok(extension, 'extension heading present');
  assert.match(extension.url, /^https:\/\/careers\.bhel\.in\/index\.jsp\?notice=[0-9a-f]{12}$/);
});

test('bhel-notices: fetch yields IN jobs, open while listed (no dates on the page)', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await bhel.fetch({ name: 'BHEL', max_notices: 50 }, ctx);
  assert.equal(jobs.length, 14);
  const chennai = jobs.find((j) => /Hindi Translator on Fixed Tenure Basis for 2 Years at BHEL PSSR Chennai/.test(j.title));
  assert.equal(chennai.location, 'Chennai');
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'BHEL');
    assert.equal(j.closingAt, undefined);
    assert.equal(j.postedAt, undefined);
  }
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('bhel-notices: probe mode caps results to 3', async () => {
  const jobs = await bhel.fetch({ max_notices: 50 }, mockCtx(HTML, { maxPages: 1 }));
  assert.equal(jobs.length, 3);
});

test('bhel-notices: empty body returns []', async () => {
  assert.deepEqual(parseBhelNotices(''), []);
  assert.deepEqual(await bhel.fetch({}, mockCtx('<html></html>')), []);
});
