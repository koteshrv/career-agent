import test from 'node:test';
import assert from 'node:assert/strict';
import getro, { extractCollectionId } from '../../sources/providers/getro.mjs';

const page = (id) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { network: { id } } } })}</script></html>`;
const NOW = Math.floor(Date.now() / 1000);
const job = (over = {}) => ({
  title: 'Eng', url: 'https://jobs.example.com/companies/x/jobs/1', organization: { name: 'X Corp' },
  locations: ['Bengaluru, India'], work_mode: 'remote', created_at: NOW - 3600, ...over,
});

test('extractCollectionId reads network.id from __NEXT_DATA__', () => {
  assert.equal(extractCollectionId(page(4283)), '4283');
  assert.equal(extractCollectionId(page('51275')), '51275');
  assert.equal(extractCollectionId('<html>nothing</html>'), null);
  assert.equal(extractCollectionId(null), null);
});

test('detect needs an explicit getro_collection', () => {
  assert.equal(getro.detect({ careers_url: 'https://jobs.example.com/jobs' }), null);
  assert.equal(getro.detect({ getro_collection: 12 }).url, 'https://api.getro.com/api/v2/collections/12/search/jobs');
});

test('fetch: resolves id, paginates newest-first, stops at the age cutoff, uses portfolio company', async () => {
  const bodies = [];
  const ctx = {
    sleep: async () => {},
    fetchText: async () => page(99),
    fetchJson: async (url, opts) => {
      bodies.push({ url, opts });
      return { results: { count: 40, jobs: [job(), job({ url: 'https://jobs.example.com/old', created_at: NOW - 400 * 86400 })] } };
    },
  };
  const jobs = await getro.fetch({ name: 'Fund', careers_url: 'https://jobs.example.com/jobs' }, ctx);
  assert.equal(bodies.length, 1); // stale row on page 0 ends the walk
  assert.equal(bodies[0].url, 'https://api.getro.com/api/v2/collections/99/search/jobs');
  assert.equal(bodies[0].opts.redirect, 'error');
  assert.equal(bodies[0].opts.headers.referer, 'https://jobs.example.com/');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].company, 'X Corp');
  assert.equal(jobs[0].employer, 'X Corp');
  assert.equal(jobs[0].location, 'Bengaluru, India, Remote');
});

test('fetch: first-page failure throws, missing careers_url throws', async () => {
  const ctx = { sleep: async () => {}, fetchJson: async () => { throw new Error('boom'); } };
  await assert.rejects(() => getro.fetch({ name: 'Fund', careers_url: 'https://jobs.example.com/jobs', getro_collection: 5 }, ctx), /boom/);
  await assert.rejects(() => getro.fetch({ name: 'Fund' }, ctx), /https careers_url/);
});
