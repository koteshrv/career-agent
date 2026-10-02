import test from 'node:test';
import assert from 'node:assert/strict';
import cars24, { parseCars24Jobs } from '../../sources/providers/cars24.mjs';

const row = (id, over = {}) => ({
  job_id: id,
  job_title: `Sales Lead ${id}`,
  location_city: ['Pune', ' Pune ', 'Mumbai', ''],
  location: ['Pune, Maharashtra, India (Pune_HQ)'],
  location_country: 'India',
  post_on_careers_page: 0,
  job_created_timestamp: '05-08-2026 14:39:57',
  ...over,
});

test('id and explicit-only detect', () => {
  assert.equal(cars24.id, 'cars24');
  assert.ok(cars24.detect({ provider: 'cars24' })?.url);
  assert.equal(cars24.detect({ careers_url: 'https://careers.cars24.com/' }), null);
  assert.equal(cars24.detect(null), null);
});

test('normalizes a row: site-style slug URL, de-duplicated cities, IST timestamp', () => {
  const jobs = parseCars24Jobs({ data: [row('a1', { job_title: 'Builder - Key Accounts (West)' })] }, 'Acme');
  assert.deepEqual(jobs, [{
    title: 'Builder - Key Accounts (West)',
    url: 'https://careers.cars24.com/builder-key-accounts-west/?id=a1',
    company: 'Acme',
    location: 'Pune | Mumbai',
    postedAt: Date.parse('2026-08-05T14:39:57+05:30'),
  }]);
});

test('keeps rows the page lists regardless of post_on_careers_page', () => {
  const jobs = parseCars24Jobs({ data: [row('a1', { post_on_careers_page: 1 }), row('a2', { post_on_careers_page: 0 })] }, 'Acme');
  assert.equal(jobs.length, 2);
});

test('location falls back to first full location, then country', () => {
  const [a, b] = parseCars24Jobs({ data: [
    row('a1', { location_city: [] }),
    row('a2', { location_city: undefined, location: [], }),
  ] }, 'Acme');
  assert.equal(a.location, 'Pune, Maharashtra, India (Pune_HQ)');
  assert.equal(b.location, 'India');
});

test('drops bad rows and duplicates; bad date is omitted', () => {
  const jobs = parseCars24Jobs({ data: [
    row('a1'),
    row('a1'),
    row('a3', { job_title: ' ' }),
    row('a4', { job_title: '!!!' }),
    row(''),
    row('\uD800'),
    null,
    row('a5', { job_created_timestamp: 'nope' }),
  ] }, 'Acme');
  assert.deepEqual(jobs.map(j => j.url.split('?id=')[1]), ['a1', 'a5']);
  assert.equal(jobs[1].postedAt, undefined);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseCars24Jobs(null, 'Acme'), []);
  assert.deepEqual(parseCars24Jobs({ data: [] }, 'Acme'), []);
  assert.deepEqual(parseCars24Jobs({ data: null }, 'Acme'), []);
  assert.throws(() => parseCars24Jobs({ jobs: [] }, 'Acme'), /jobs/);
});

test('fetch makes one request with redirect:error and the site Origin', async () => {
  const calls = [];
  const ctx = { sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return { data: [row('a1')] }; } };
  const jobs = await cars24.fetch({ name: 'Acme', provider: 'cars24' }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.redirect, 'error');
  assert.equal(calls[0].opts.headers.origin, 'https://careers.cars24.com');
});
