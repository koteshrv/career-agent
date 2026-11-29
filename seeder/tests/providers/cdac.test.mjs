import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import cdac, { parseCdacOpenings } from '../../sources/providers/cdac.mjs';

// The openings sections of https://www.cdac.in/index.aspx?id=current_jobs, verbatim (2026-10-18).
const HTML = readFileSync(new URL('../fixtures/cdac-current-jobs.html', import.meta.url), 'utf8');

function ctxFrom(reply) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); if (reply instanceof Error) throw reply; return reply; } };
}

test('id and explicit-only detect', () => {
  assert.equal(cdac.id, 'cdac');
  assert.ok(cdac.detect({ provider: 'cdac' })?.url);
  assert.equal(cdac.detect({ careers_url: 'https://www.cdac.in/index.aspx?id=career' }), null);
});

test('openings: title, link, date, city; select lists, notices, commented-out and Notifications items dropped', () => {
  const jobs = parseCdacOpenings(HTML, 'Acme');
  const titles = jobs.map((j) => j.title);
  assert.equal(jobs.length, 8);
  assert.ok(!titles.some((t) => /Select List|Notice Regarding|Cancellation|Corrigendum|Written Examination/i.test(t)));
  assert.ok(!titles.some((t) => /Pune invites/.test(t)), 'commented-out item must not appear');
  const walkIn = jobs.find((j) => j.title.startsWith('Walk-In Interview for Various Positions at C-DAC CINE'));
  assert.equal(walkIn.url, 'https://www.cdac.in/index.aspx?id=pdf_hrd_sil&dynamicId=Walk-In-Positions-PMS-PE.pdf');
  assert.equal(walkIn.location, 'Guwahati');
  assert.equal(walkIn.postedAt, Date.UTC(2026, 8, 25));
  assert.match(walkIn.description, /Project Manager, Senior Project Engineer, Project Engineer/);
  assert.equal(jobs[0].url, 'https://careers.cdac.in/');
  assert.ok(jobs.some((j) => /Adjunct Scientist/.test(j.title)), 'rolling advertisements are openings');
});

test('openings: entities decoded, off-site links dropped, empty → [], layout change → throw', () => {
  const page = (p) => `<h3 class="x">Current Openings</h3>${p}<h3 class="y">Notifications</h3>`;
  assert.equal(parseCdacOpenings(page('<p><a href="/index.aspx?id=a"><strong>R&amp;D Engineer</strong></a></p>'), 'Acme')[0].title, 'R&D Engineer');
  assert.deepEqual(parseCdacOpenings(page('<p><a href="https://evil.example/x"><strong>Engineer</strong></a></p>'), 'Acme'), []);
  assert.deepEqual(parseCdacOpenings(page(''), 'Acme'), []);
  assert.deepEqual(parseCdacOpenings('', 'Acme'), []);
  assert.throws(() => parseCdacOpenings('<html>maintenance</html>', 'Acme'), /layout changed/);
});

test('fetch: tech filter reads sub-link text, all_posts keeps the rest, redirect:error', async () => {
  const ctx = ctxFrom(HTML);
  const jobs = await cdac.fetch({ name: 'Acme' }, ctx);
  assert.ok(jobs.some((j) => j.title.startsWith('Walk-In Interview for Various Positions'))); // generic title, tech sub-link
  assert.ok(!jobs.some((j) => /Consultant \(Part time\/Visiting\)/.test(j.title)));
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  const all = await cdac.fetch({ name: 'Acme', all_posts: true }, ctxFrom(HTML));
  assert.ok(all.length > jobs.length);
});
