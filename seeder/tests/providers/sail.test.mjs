import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sail, { parseSailNotices, plantCodeOf } from '../../sources/providers/sail.mjs';

const read = (f) => readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8');
const ARCHIVE = read('sail-archive-jobs.html');
const PAGES = {
  'https://sailcareers.com/Archive.aspx?Section=Jobs': ARCHIVE,
  'https://sailcareers.com/Default.aspx?PlantName=BHILAI': read('sail-plant-bhilai.html'),
  'https://sailcareers.com/Default.aspx?PlantName=BSP': read('sail-plant-bsp.html'),
  'https://sailcareers.com/Default.aspx?PlantName=SAIL-CFP': read('sail-plant-sail-cfp.html'),
};
const NOW = Date.UTC(2026, 10, 18); // 2026-11-18, fixed clock

function mockCtx(pages = PAGES) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      return pages[url] ?? '<html></html>';
    },
  };
}

test('sail: id and detect', () => {
  assert.equal(sail.id, 'sail');
  assert.ok(sail.detect({ provider: 'sail' })?.url);
  assert.ok(sail.detect({ careers_url: 'https://sailcareers.com/' })?.url);
  assert.equal(sail.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(sail.detect(null), null);
});

test('sail: archive parse drops login-gated links and non-openings', () => {
  const notices = parseSailNotices(ARCHIVE);
  assert.equal(notices.length, 70);
  assert.ok(notices.every((n) => !/login\.php/.test(n.url)));
  assert.ok(notices.every((n) => !/\b(result|call letter|cut.?off|corrigendum)\b/i.test(n.title)));
  assert.ok(!notices.some((n) => /RESULT OF PERSONAL INTERVIEW/i.test(n.title)));
});

test('sail: plant code from filename prefix, else from the plant page', () => {
  assert.equal(plantCodeOf('https://aima-web-images.s3.ap-south-1.amazonaws.com/sailcareers.com/Downloads/RSP_News & Jobs_15102026_093310.pdf'), 'RSP');
  assert.equal(plantCodeOf('https://x/Downloads/SAIL-CFP_News & Jobs_29092026_155450.pdf'), 'SAIL-CFP');
  assert.equal(plantCodeOf('SAIL2026YPCMO/', 'CM'), 'CM');
  assert.equal(plantCodeOf('SAIL2026YPCMO/'), '');
});

test('sail: posted date comes from the filename timestamp', () => {
  const n = parseSailNotices(ARCHIVE).find((x) => /DSP_Jobs_10102026_105719\.pdf$/.test(x.url));
  assert.ok(n);
  assert.equal(n.postedAt, Date.UTC(2026, 9, 10));
  assert.equal(n.plant, 'DSP');
});

test('sail: fetch merges archive and plant pages, one job per URL, plant as location', async () => {
  const ctx = mockCtx();
  const jobs = await sail.fetch({ now: NOW }, ctx);
  assert.equal(ctx.calls.length, 15); // archive + 14 plant filters
  assert.equal(new Set(jobs.map((j) => j.url)).size, jobs.length);
  assert.equal(jobs.length, 33);
  const rsp = jobs.find((j) => /RSP_News.*_15102026_093310/.test(j.url));
  assert.equal(rsp.location, 'Rourkela Steel Plant, Rourkela, Odisha, India');
  assert.equal(rsp.country_code, 'IN');
  assert.equal(rsp.company, 'Steel Authority of India Limited (SAIL)');
  assert.equal(rsp.postedAt, Date.UTC(2026, 9, 15));
});

test('sail: expiry drops notices older than 6 months from posting', async () => {
  const jobs = await sail.fetch({ now: Date.UTC(2027, 0, 15) }, mockCtx());
  assert.ok(jobs.length < 33);
  assert.ok(jobs.every((j) => j.postedAt === undefined || j.postedAt > Date.UTC(2026, 6, 15)));
});
