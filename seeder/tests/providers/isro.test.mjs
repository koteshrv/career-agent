import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import isro, { parseIsroTable, parseIsroExtensions } from '../../sources/providers/isro.mjs';

// Real rows trimmed from www.isro.gov.in (2026-10-18).
const TABLE = readFileSync(new URL('../fixtures/isro-viewall.html', import.meta.url), 'utf8');
const NOTICES = readFileSync(new URL('../fixtures/isro-careers.html', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 9, 18, 6);

function ctxFrom(replies) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      const r = replies.shift();
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

test('id and explicit-only detect', () => {
  assert.equal(isro.id, 'isro');
  assert.ok(isro.detect({ provider: 'isro' })?.url.startsWith('https://www.isro.gov.in/'));
  assert.equal(isro.detect({ careers_url: 'https://www.isro.gov.in/Careers.html' }), null);
  assert.equal(isro.detect(null), null);
});

test('table: title = post + advert number, centre → city, dates, absolute same-host URL', () => {
  const rows = parseIsroTable(TABLE, 'Acme');
  assert.equal(rows.length, 5);
  const lpsc = rows.find((r) => r.url.endsWith('/LPSCRecruitment14.html'));
  assert.equal(lpsc.title, "Recruitment to the post of Scientist / Engineer 'SC' (Advt. No. LPSC/03/2026)");
  assert.equal(lpsc.location, 'Thiruvananthapuram');
  assert.equal(lpsc.company, 'Acme');
  assert.equal(lpsc.postedAt, Date.UTC(2026, 8, 29));
  assert.equal(lpsc.closingAt, Date.UTC(2026, 9, 13));
  assert.match(lpsc.description, /Last date of submission 13 Oct 2026/);
  const dos = rows.find((r) => r.url.endsWith('/DOSRecruitment10.html'));
  assert.equal(dos.closingAt, undefined); // blank closeDate cell
  assert.equal(dos.location, 'Bengaluru');
  assert.ok(rows.some((r) => r.url === 'https://www.isro.gov.in/SACRecruitment12.htm'));
});

test('table: entities decoded, off-site links dropped, empty → [], layout change → throw', () => {
  const row = (post, href) => `<tbody class="list"><tr><td class="location">Space Applications Centre(SAC)</td><td class="post">${post}</td><td class="advNo">SAC:9</td><td class="openDate">Oct 01, 2026</td><td class="closeDate">Oct 30, 2026</td><td class="moreDetails"><button onclick="window.location.href='${href}';"></button></td></tr></tbody>`;
  assert.equal(parseIsroTable(row('R&amp;D Engineer', 'X.html'), 'Acme')[0].title, 'R&D Engineer (Advt. No. SAC:9)');
  assert.deepEqual(parseIsroTable(row('Engineer', 'https://evil.example/x.html'), 'Acme'), []);
  assert.deepEqual(parseIsroTable('', 'Acme'), []);
  assert.deepEqual(parseIsroTable('<tbody class="list"></tbody>', 'Acme'), []);
  assert.throws(() => parseIsroTable('<html>maintenance</html>', 'Acme'), /layout changed/);
});

test('extensions: "last date ... revised to" overrides; the fee line does not', () => {
  const ext = parseIsroExtensions(NOTICES);
  assert.equal(ext.get('https://www.isro.gov.in/IPRCRecruitment4.html'), Date.UTC(2026, 9, 24));
  assert.equal(ext.has('https://www.isro.gov.in/LPSCRecruitment14.html'), false);
});

test('fetch: open + tech only, extension applied, redirect:error on both requests', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const ctx = ctxFrom([TABLE, NOTICES]);
  const jobs = await isro.fetch({ name: 'Acme' }, ctx);
  // IPRC closed on 05 Oct in the table but was extended to 24 Oct; LPSC closed 13 Oct;
  // DOS and HSFC are open but not tech posts.
  assert.deepEqual(jobs.map((j) => j.url), ['https://www.isro.gov.in/IPRCRecruitment4.html']);
  assert.equal(jobs[0].closingAt, Date.UTC(2026, 9, 24));
  assert.equal(jobs[0].location, 'Mahendragiri');
  assert.equal(ctx.calls.length, 2);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');

  const all = await isro.fetch({ name: 'Acme', all_posts: true }, ctxFrom([TABLE, NOTICES]));
  assert.equal(all.length, 3);
});

test('fetch: notices failure keeps the table; probe makes one request and propagates', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const jobs = await isro.fetch({ name: 'Acme', all_posts: true }, ctxFrom([TABLE, Object.assign(new Error('HTTP 404'), { status: 404 })]));
  assert.equal(jobs.length, 2); // DOS + HSFC; IPRC stays closed without the extension
  const probe = ctxFrom([TABLE]);
  probe.maxPages = 1;
  await isro.fetch({ name: 'Acme' }, probe);
  assert.equal(probe.calls.length, 1);
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  const failing = ctxFrom([boom]);
  failing.maxPages = 1;
  await assert.rejects(isro.fetch({ name: 'Acme' }, failing), (e) => e === boom);
});
