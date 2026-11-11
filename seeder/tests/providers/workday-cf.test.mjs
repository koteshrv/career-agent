// Regressions: Vena/Vialto (WAF 403 on numeric "limit"), Fluor (JSON with "<html" read as a challenge page), Dollar Tree (US "CA-Delhi" read as India).
import test from 'node:test';
import assert from 'node:assert/strict';
import workday, { findCountryFacet } from '../../sources/providers/workday.mjs';
import { fetchJson } from '../../sources/providers/_http.mjs';

test('workday: limit goes out as a string (a numeric limit is 403d by the wd102/wd107 WAF)', async () => {
  let body;
  const ctx = { sleep: async () => {}, fetchJson: async (_u, o) => { body = JSON.parse(o.body); return { total: 0, jobPostings: [], facets: [] }; } };
  await workday.fetch({ name: 'Vena', careers_url: 'https://venaenergy.wd102.myworkdayjobs.com/external' }, ctx);
  assert.equal(body.limit, '20');
});

test('fetchJson: a JSON body that embeds an <html> document is data, not a challenge', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ positions: [{ job_description: '<!DOCTYPE html><html><body>x</body></html>' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  try { assert.equal((await fetchJson('https://fluor.eightfold.ai/api/apply/v2/jobs')).positions.length, 1); } finally { globalThis.fetch = real; }
});

test('fetchJson: an HTML page is still a challenge', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('<html><title>Just a moment...</title></html>', { status: 200 });
  try { await assert.rejects(fetchJson('https://x.test/'), /cloudflare/); } finally { globalThis.fetch = real; }
});

test('findCountryFacet: US state-coded locations are not India (CA-Delhi, Delhi Township OH), Indian ones still are', () => {
  const loc = (names) => ({ facets: [{ facetParameter: 'locations', values: names.map((d, i) => ({ id: `l${i}`, descriptor: d, count: 1 })) }] });
  const hit = findCountryFacet(loc(['CA-Delhi', 'Store 02274 Delhi Township OH', 'IN-Kokomo', 'Hyderabad, TS 500081', 'Bengaluru', 'IN-Pune']), ['India']);
  assert.deepEqual(hit.ids, ['l3', 'l4', 'l5']);
});
