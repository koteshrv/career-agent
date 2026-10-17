import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sbi, { parseSbiAdverts, parseSbiPosts } from '../../sources/providers/sbi.mjs';

// Real markup trimmed from sbi.bank.in and recruitment.sbi.bank.in (2026-10-18).
const LIST = readFileSync(new URL('../fixtures/sbi-current-openings.html', import.meta.url), 'utf8');
const APPLY = readFileSync(new URL('../fixtures/sbi-apply.html', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 9, 18, 6);
const NOT_FOUND = () => Object.assign(new Error('HTTP 404'), { status: 404 });

function ctxFrom(replies) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      const r = typeof replies === 'function' ? replies(url) : replies.shift();
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

test('id and explicit-only detect', () => {
  assert.equal(sbi.id, 'sbi');
  assert.ok(sbi.detect({ provider: 'sbi' })?.url);
  assert.equal(sbi.detect({ careers_url: 'https://sbi.bank.in/web/careers/current-openings' }), null);
  assert.equal(sbi.detect(undefined), null);
});

test('adverts: number, heading without the blinking note, dates, English PDF, apply link', () => {
  const ads = parseSbiAdverts(LIST);
  assert.deepEqual(ads.map((a) => a.advtNo), ['CRPD/SCO/2026-27/30', 'CRPD/SCO/2026-27/24', 'CRPD/SCO/2026-27/20', 'CRPD/SCO/2026-27/21']);
  const [a30, a24, a20, a21] = ads;
  assert.equal(a30.heading, 'ENGAGEMENT OF SPECIALIST CADRE OFFICERS ON FIXED TERM EMPLOYMENT BASIS');
  assert.equal(a30.postedAt, Date.UTC(2026, 9, 19));
  assert.equal(a30.closingAt, Date.UTC(2026, 10, 9));
  assert.match(a30.pdfUrl, /^https:\/\/sbi\.bank\.in\/documents\/.+_Detail_ADV_CRPD_SCO_2026-27_30\.pdf\//);
  assert.equal(a30.applyUrl, 'https://recruitment.sbi.bank.in/crpd-sco-2026-27-30/apply');
  assert.doesNotMatch(a24.pdfUrl, /Hindi/i); // "Hindi / English" → the English link
  assert.match(a20.heading, /DEAN, FACULTY & MARKETING EXECUTIVE/); // &amp; decoded
  assert.equal(a21.closingAt, undefined); // results-only advert: no last date
});

test('adverts: empty → [], recognisable empty page → [], unknown page → throw', () => {
  assert.deepEqual(parseSbiAdverts(''), []);
  assert.deepEqual(parseSbiAdverts('<div id="jobLinks"></div>'), []);
  assert.throws(() => parseSbiAdverts('<html>Access denied</html>'), /layout changed/);
});

test('apply page: one post per data-id, entities decoded, registration window', () => {
  const posts = parseSbiPosts(APPLY);
  assert.deepEqual(posts, [
    { id: '824', name: 'AI Solution Architect', postedAt: Date.UTC(2026, 9, 19), closingAt: Date.UTC(2026, 10, 9) },
    { id: '825', name: 'Enterprise AI Architect', postedAt: Date.UTC(2026, 9, 19), closingAt: Date.UTC(2026, 10, 9) },
  ]);
  assert.deepEqual(parseSbiPosts('<a data-id="9" data-name="R&amp;D Systems Officer">'), [{ id: '9', name: 'R&D Systems Officer', postedAt: undefined, closingAt: undefined }]);
});

test('fetch: open adverts only, one row per post with a distinct URL, redirect:error everywhere', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const ctx = ctxFrom((url) => (url.includes('2026-27-30') ? APPLY : url.includes('recruitment.sbi') ? NOT_FOUND() : LIST));
  const jobs = await sbi.fetch({ name: 'Acme' }, ctx);
  // /30 and /24 are open (/20 closed 16 Oct, /21 has no last date); /30's posts are tech,
  // /24's apply page failed so it is one generic, non-tech advert row.
  assert.deepEqual(jobs.map((j) => j.title), ['AI Solution Architect (Advt. No. CRPD/SCO/2026-27/30)', 'Enterprise AI Architect (Advt. No. CRPD/SCO/2026-27/30)']);
  assert.match(jobs[0].url, /\.pdf\/[^?]+\?t=\d+&post=824$/);
  assert.notEqual(jobs[0].url, jobs[1].url);
  assert.equal(jobs[0].location, 'India');
  assert.equal(jobs[0].company, 'Acme');
  assert.match(jobs[0].description, /Apply: https:\/\/recruitment\.sbi\.bank\.in\/crpd-sco-2026-27-30\/apply/);
  assert.deepEqual(ctx.calls.map((c) => c.url.split('/')[2]), ['sbi.bank.in', 'recruitment.sbi.bank.in', 'recruitment.sbi.bank.in']);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');

  const all = await sbi.fetch({ name: 'Acme', all_posts: true }, ctxFrom((url) => (url.includes('2026-27-30') ? APPLY : url.includes('recruitment.sbi') ? NOT_FOUND() : LIST)));
  assert.equal(all.length, 3);
  assert.equal(all[2].title, 'ENGAGEMENT OF SPECIALIST CADRE OFFICER ON CONTRACT BASIS (Advt. No. CRPD/SCO/2026-27/24)');
});

test('fetch: a probe reads the list only', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const ctx = ctxFrom([LIST]);
  ctx.maxPages = 1;
  await sbi.fetch({ name: 'Acme', all_posts: true }, ctx);
  assert.equal(ctx.calls.length, 1);
});
