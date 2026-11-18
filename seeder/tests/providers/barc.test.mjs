import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import barc, { parseBarcArchive, parseBarcLatestOpenings, resolveBarcLocation } from '../../sources/providers/barc.mjs';

const ARCHIVE_HTML = readFileSync(new URL('../fixtures/barc-nb-archive.html', import.meta.url), 'utf8');
const HOME_HTML = readFileSync(new URL('../fixtures/barc-home.html', import.meta.url), 'utf8');

function mockCtx(archiveHtml, homeHtml) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      if (url.includes('nbArchive.jsp')) return archiveHtml;
      if (url.includes('barcrecruit/')) return homeHtml;
      return archiveHtml;
    },
  };
}

test('barc: id and detect', () => {
  assert.equal(barc.id, 'barc');
  assert.ok(barc.detect({ provider: 'barc' })?.url);
  assert.ok(barc.detect({ provider: 'barc-notices' })?.url);
  assert.ok(barc.detect({ careers_url: 'https://recruit.barc.gov.in/barcrecruit/' })?.url);
  assert.equal(barc.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(barc.detect(null), null);
});

test('barc: resolveBarcLocation resolves cities and states correctly', () => {
  assert.equal(resolveBarcLocation('Trombay Recruitment Section - I'), 'Mumbai, Maharashtra');
  assert.equal(resolveBarcLocation('posts in BARC, Mumbai & RMRC, Kolkata'), 'Mumbai, Maharashtra');
  assert.equal(resolveBarcLocation('BARC Mysuru facility'), 'Mysuru, Karnataka');
  assert.equal(resolveBarcLocation('Kalpakkam nuclear complex'), 'Kalpakkam, Tamil Nadu');
  assert.equal(resolveBarcLocation('General Central Service'), 'India');
});

test('barc: parseBarcArchive filters results and Hindi duplicates, extracts notices', () => {
  const notices = parseBarcArchive(ARCHIVE_HTML);
  // Row 4 (written test result) was dropped
  // Row 7 (Hindi duplicate of Row 6 Research Associate) was dropped
  // Row 3 (duplicate pid of Row 2) was dropped
  assert.ok(notices.length >= 3);

  const n1 = notices.find((n) => n.pid === '998');
  assert.ok(n1);
  assert.equal(n1.advtNo, '06/2026(R-I)');
  assert.match(n1.subject, /Inviting applications for appointment to the posts of SA\/B & SA\/C/);
  assert.equal(n1.docUrl, 'https://recruit.barc.gov.in/barcrecruit/appmanager/UserApps/getDocument?action=docfile&pid=998');
  assert.equal(n1.postedAt, Date.UTC(2026, 6, 16)); // 16/07/2026

  // Verify result notice was filtered out
  assert.equal(notices.some((n) => /result of written test/i.test(n.subject)), false);

  // Verify Hindi duplicate was filtered out
  assert.equal(notices.some((n) => /hindi version/i.test(n.subject)), false);
});

test('barc: parseBarcLatestOpenings extracts dates and metadata', () => {
  const map = parseBarcLatestOpenings(HOME_HTML);
  assert.ok(map.size >= 2);

  const advt1 = map.get('pid:998');
  assert.ok(advt1);
  assert.equal(advt1.advtNo, '06/2026(R-I)');
  assert.equal(advt1.place, 'Trombay');
  assert.equal(advt1.postedAt, Date.UTC(2026, 6, 17)); // 17/07/2026
  assert.equal(advt1.closingAt, Date.UTC(2026, 7, 18)); // 18/08/2026
});

test('barc: fetch enriches notices with dates, sets country_code and filters open tech posts', async (t) => {
  // Set mock date inside the opening window of Advt 06/2026(R-I) (closing 18/08/2026)
  const now = Date.UTC(2026, 7, 1, 10);
  t.mock.timers.enable({ apis: ['Date'], now });

  const ctx = mockCtx(ARCHIVE_HTML, HOME_HTML);
  const jobs = await barc.fetch({ name: 'Bhabha Atomic Research Centre', all_posts: true }, ctx);

  assert.ok(jobs.length >= 1);
  const j1 = jobs.find((j) => j.url.includes('pid=998'));
  assert.ok(j1);
  assert.match(j1.title, /SA\/B & SA\/C/);
  assert.equal(j1.company, 'Bhabha Atomic Research Centre');
  assert.equal(j1.country_code, 'IN');
  assert.equal(j1.location, 'Mumbai, Maharashtra');
  assert.equal(j1.closingAt, Date.UTC(2026, 7, 18));
  assert.ok(j1.description.includes('Official Notice Document:'));
});

test('barc: probe mode makes 1 request without home fetch', async () => {
  const ctx = mockCtx(ARCHIVE_HTML, HOME_HTML);
  ctx.maxPages = 1;

  const jobs = await barc.fetch({ all_posts: true }, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].url.includes('nbArchive.jsp'));
});
