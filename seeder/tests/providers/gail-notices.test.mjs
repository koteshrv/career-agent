import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import gail, { parseGailNotices } from '../../sources/providers/gail-notices.mjs';

const HTML = readFileSync(new URL('../fixtures/gail-vacancies.html', import.meta.url), 'utf8');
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

test('gail-notices: id and detect', () => {
  assert.equal(gail.id, 'gail-notices');
  assert.ok(gail.detect({ provider: 'gail-notices' })?.url);
  assert.ok(gail.detect({ careers_url: 'https://www.gailonline.com/Vacancies.html' })?.url);
  assert.equal(gail.detect({ careers_url: 'https://iocl.com/latest-job-opening' }), null);
  assert.equal(gail.detect(null), null);
});

test('gail-notices: parses only the current tab, never the shortlisted tab', () => {
  const all = parseGailNotices(HTML);
  assert.equal(all.length, 106);
  // Cutting the page at the shortlisted key must not change the result.
  const cut = HTML.slice(0, HTML.indexOf('shortlisted:', HTML.indexOf('const careerData = {')));
  assert.equal(parseGailNotices(cut).length, 106);
});

test('gail-notices: no login, apply or exam-portal links are ever used', () => {
  const all = parseGailNotices(HTML);
  assert.ok(all.every((n) => n.url.startsWith('https://www.gailonline.com/')), 'own host only');
  assert.ok(!all.some((n) => /gailebank|login|digialm/i.test(n.url)));
});

test('gail-notices: dates and advertisement numbers from the card', () => {
  const legal = parseGailNotices(HTML).find((n) => /LEGAL DISCIPLINE/.test(n.title));
  assert.equal(legal.advt, 'GAIL/OPEN/LAW/2/2026');
  assert.equal(legal.postedAt, Date.UTC(2026, 10, 3));
  assert.equal(legal.closingAt, Date.UTC(2026, 11, 2));
  assert.equal(legal.url, 'https://www.gailonline.com/careers/currentOpnning/CGM-Law-Advertisement-03-11-2026.pdf');
});

test('gail-notices: fetch keeps open notices (closing date or posted within 6 months), IN jobs', async () => {
  const ctx = mockCtx(HTML);
  const jobs = await gail.fetch({ name: 'GAIL (India) Limited', max_notices: 50 }, ctx);
  assert.equal(jobs.length, 7);
  assert.ok(jobs.some((j) => /LEGAL DISCIPLINE/.test(j.title) && j.closingAt === Date.UTC(2026, 11, 2)));
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'GAIL (India) Limited');
    assert.equal(typeof j.location, 'string');
  }
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.match(ctx.calls[0].opts.headers['User-Agent'], /Mozilla\/5\.0/);
});

test('gail-notices: a page that is not GAIL\'s own is refused, not stored', async () => {
  const otherCompany = HTML.replace(/<title>[^<]*<\/title>/i, '<title>Indian Oil - Latest Job Opening</title>');
  await assert.rejects(gail.fetch({}, mockCtx(otherCompany)), /did not return GAIL's own page/);
});

test('gail-notices: probe mode caps results to 3', async () => {
  const jobs = await gail.fetch({ max_notices: 50 }, mockCtx(HTML, { maxPages: 1 }));
  assert.equal(jobs.length, 3);
});

test('gail-notices: empty body returns []', () => {
  assert.deepEqual(parseGailNotices(''), []);
  assert.deepEqual(parseGailNotices('<html></html>'), []);
});
