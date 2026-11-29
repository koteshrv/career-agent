import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import careerviet, { parseListingPage, buildListUrl, assertParsedSomething } from '../../sources/providers/careerviet.mjs';

// Two real cards trimmed from careerviet.vn/viec-lam/devops-k-vi.html (2026-10-17).
const HTML = readFileSync(new URL('../fixtures/careerviet-listing.html', import.meta.url), 'utf8');

test('parses cards: title, url, REAL employer, location, postedAt', () => {
  const jobs = parseListingPage(HTML);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'DevOps');
  assert.equal(jobs[0].company, 'CÔNG TY CỔ PHẦN DƯỢC PHẨM FPT LONG CHÂU');
  assert.equal(jobs[0].url, 'https://careerviet.vn/vi/tim-viec-lam/devops.35C8604B.html');
  assert.equal(jobs[0].location, 'Hồ Chí Minh');
  assert.ok(Number.isFinite(jobs[0].postedAt));
});

test('buildListUrl: keyword slug, page suffix', () => {
  assert.equal(buildListUrl({}, 1), 'https://careerviet.vn/viec-lam/tat-ca-viec-lam-vi.html');
  assert.equal(buildListUrl({ searchKeywords: 'Dev Ops' }, 1), 'https://careerviet.vn/viec-lam/dev-ops-k-vi.html');
  assert.equal(buildListUrl({ searchKeywords: 'devops' }, 3), 'https://careerviet.vn/viec-lam/devops-k-trang-3-vi.html');
});

test('a listing page with cards that parse to nothing throws', () => {
  assert.throws(() => assertParsedSomething('<div id="job-item-ABC1"></div>', 'u'));
  assert.doesNotThrow(() => assertParsedSomething('<html>no results</html>', 'u'));
});

test('fetch: redirect:error on every request', async () => {
  const calls = [];
  const ctx = { sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); return calls.length === 1 ? HTML : '<html></html>'; } };
  const jobs = await careerviet.fetch({ name: 'CareerViet', searchKeywords: 'devops', max_pages: 3 }, ctx);
  assert.equal(jobs.length, 2);
  for (const c of calls) assert.equal(c.opts.redirect, 'error');
});
