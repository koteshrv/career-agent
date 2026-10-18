import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import cognizant, { parseCognizantSearch, parseCognizantSitemap } from '../../sources/providers/cognizant.mjs';

const FIXTURE = readFileSync(new URL('../fixtures/cognizant-search.html', import.meta.url), 'utf8');
const U = id => `https://careers.cognizant.com/global-en/jobs/${id}/`;
const card = (id, loc) => `<div class="card card-job" data-id="${id}"><a class="stretched-link js-view-job" href="/global-en/jobs/${id}/role/">Role ${id}</a>
  <ul class="list-inline job-meta"><li class="list-inline-item">${loc}</li><li class="list-inline-item">Digital</li></ul></div>`;
const page = cards => `<div id="js-job-search-results">${cards.join('\n')}</div>`;

// Replies by URL: the unfiltered walk and each `pattern` walk.
function mockCtx(routes) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      const u = new URL(url);
      const r = routes(u.searchParams.get('pattern') || '', Number(u.searchParams.get('page')), u);
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

test('parses title, url and the card location (entities decoded)', () => {
  const rows = parseCognizantSearch(FIXTURE);
  assert.deepEqual(rows.map(r => r.location), [
    'BANGALORE, Karnataka, India',
    'Auburn Hills, Michigan, United States',
    'Guadalajara,JA-Aviacion, Jalisco, Mexico / Monterrey, Nuevo Leon, Mexico / Mexico City, Ciudad de Mexico, Mexico / Santiago de Queretaro, Queretaro, Mexico',
  ]);
  assert.equal(rows[0].url, 'https://careers.cognizant.com/global-en/jobs/00069672194/technology-architect/');
  assert.equal(rows[2].title, 'Principal Engineer – AWS & Kafka');
});

test('walks pages until a short one and tags each job with its work pattern', async () => {
  const full = Array.from({ length: 50 }, (_, i) => card(`1${i}`, 'Pune, Maharashtra, India'));
  const ctx = mockCtx((pattern, n) => {
    if (pattern === '') return n === 1 ? page(full) : page([card('99', 'BANGALORE, Karnataka, India'), card('98', 'Austin, Texas, United States')]);
    if (pattern === 'Hybrid') return page([card('99', 'x'), card('10', 'x')]);
    if (pattern === 'Work from Home') return page([card('98', 'x')]);
    return page([]);
  });
  const jobs = await cognizant.fetch({ company: 'Cognizant' }, ctx);
  assert.equal(jobs.length, 52);
  const by = Object.fromEntries(jobs.map(j => [j.url, j]));
  assert.equal(by[U('99') + 'role/'].location, 'BANGALORE, Karnataka, India · Hybrid');
  assert.equal(by[U('98') + 'role/'].location, 'Austin, Texas, United States · Remote');
  assert.equal(by[U('10') + 'role/'].location, 'Pune, Maharashtra, India · Hybrid');
  assert.equal(by[U('11') + 'role/'].location, 'Pune, Maharashtra, India');
  assert.ok(jobs.every(j => j.company === 'Cognizant'));
  assert.ok(ctx.calls.every(u => u.includes('pagesize=50')));
});

test('falls back to the sitemap (no locations) when the search pages are refused', async () => {
  const xml = `<url><loc>${U('00070358771')}sr-software-engineer-b2/</loc><lastmod>2026-10-01</lastmod></url>
    <url><loc>https://careers.cognizant.com/us-en/jobs/00070358771/sr-software-engineer-b2/</loc><lastmod>2026-10-01</lastmod></url>`;
  const ctx = mockCtx((_p, _n, u) => u.pathname === '/sitemap.xml' ? xml : Object.assign(new Error('403'), { status: 403 }));
  const jobs = await cognizant.fetch({ company: 'Cognizant' }, ctx);
  assert.deepEqual(jobs.map(j => [j.title, j.location]), [['Sr Software Engineer B2', 'Unknown']]);
  assert.equal(parseCognizantSitemap(xml).length, 1);
});
