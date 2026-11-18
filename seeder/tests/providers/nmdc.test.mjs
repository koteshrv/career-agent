import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import nmdc, { parseNmdcCareers } from '../../sources/providers/nmdc.mjs';

const PAYLOAD = JSON.parse(readFileSync(new URL('../fixtures/nmdc-careers-api.json', import.meta.url), 'utf8'));
const API = 'https://www.nmdc.co.in/cms-admin/api/others/Careers?lang=En';
// Fixture "now": 18 Nov 2026, when the fixture was captured.
const NOW = Date.UTC(2026, 10, 18, 6);

test('nmdc: id and detect', () => {
  assert.equal(nmdc.id, 'nmdc');
  assert.ok(nmdc.detect({ provider: 'nmdc' })?.url);
  assert.ok(nmdc.detect({ careers_url: 'https://www.nmdc.co.in/careers' })?.url);
  assert.equal(nmdc.detect({ careers_url: 'https://example.com/careers' }), null);
  assert.equal(nmdc.detect(null), null);
});

test('nmdc: parse keeps openings, drops results, admissions and CSR items', () => {
  const all = parseNmdcCareers(PAYLOAD, Date.UTC(2026, 10, 18));
  // 10 items in the fixture; 199 (provisional selection), 197 (admission), 198 and 196 (CSR scholarships) are not openings.
  // 190, 183 and 180 are older than the 6-month window at this "now", so only 201, 200 and 195 stay; the Mozambique MD & CEO notice (an overseas post) is dropped, leaving two.
  assert.deepEqual(all.map((j) => j.title.slice(0, 24)), [
    'Walk-in Interview for Do',
    'Advertisement of PESB fo',
  ]);
});

test('nmdc: each job has IN country, company, a notice link and no closing date', () => {
  const jobs = parseNmdcCareers(PAYLOAD, NOW);
  assert.equal(jobs.length, 2);
  for (const j of jobs) {
    assert.equal(j.country_code, 'IN');
    assert.equal(j.company, 'NMDC Limited');
    assert.equal(j.closingAt, undefined);
    assert.match(j.url, /^https:\/\/www\.nmdc\.co\.in\/cms-admin\/Upload\/Career_Documents\/.+\.pdf$/);
    assert.ok(j.description.includes(`Official Notice: ${j.url}`));
  }
  assert.equal(jobs[0].postedAt, Date.UTC(2026, 8, 1));
  assert.equal(new Set(jobs.map((j) => j.url)).size, jobs.length);
});

test('nmdc: 6-month cap from the notice date, and the same list at a later time', () => {
  // 3 Jun 2026 + 180 days = 30 Nov 2026: still open on 18 Nov, closed after that.
  const late = parseNmdcCareers(PAYLOAD, Date.UTC(2026, 11, 2));
  assert.deepEqual(late.map((j) => j.postedAt), [Date.UTC(2026, 8, 1)]);
});

test('nmdc: item without a PDF links to its apply page, else to the careers page with a query key', () => {
  const payload = { data: { career_list: [
    { id: 7, title: 'Employment Notification X', date: '10 November 2026', attachment: '', content: '<p><a href="https://apply.example.org/x">Apply</a></p>' },
    { id: 8, title: 'Walk-in Interview Y', date: '10 November 2026', attachment: '', content: '' },
  ] } };
  const jobs = parseNmdcCareers(payload, NOW);
  assert.equal(jobs[0].url, 'https://apply.example.org/x');
  assert.equal(jobs[1].url, 'https://www.nmdc.co.in/careers?career=8');
});

test('nmdc: empty and malformed payloads', () => {
  assert.deepEqual(parseNmdcCareers({ data: { career_list: [] } }, NOW), []);
  assert.throws(() => parseNmdcCareers({ data: { career_gist: {} } }, NOW), /no data\.career_list/);
  assert.throws(() => parseNmdcCareers({}, NOW), /no data\.career_list/);
});

test('nmdc: fetch replays the page headers, uses TLS and waits 2 s before the API call', async () => {
  const calls = [];
  const sleeps = [];
  const ctx = {
    now: NOW,
    pageHeaders: async () => ({ apikey: 'stub-key-for-test', accept: 'application/json, text/plain, */*' }),
    sleep: async (ms) => { sleeps.push(ms); calls.push('sleep'); },
    fetchJson: async (url, opts) => { calls.push(url); assert.equal(opts.redirect, 'error'); assert.equal(opts.headers.apikey, 'stub-key-for-test'); return PAYLOAD; },
  };
  const jobs = await nmdc.fetch({}, ctx);
  assert.deepEqual(calls, ['sleep', API]);
  assert.deepEqual(sleeps, [2000]);
  assert.equal(jobs.length, 2);
});

test('nmdc: the provider source holds no hardcoded API key', () => {
  const src = readFileSync(new URL('../../sources/providers/nmdc.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /apikey['"]?\s*[:=]\s*['"][^'"]+['"]/i);
});
