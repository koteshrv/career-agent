import test from 'node:test';
import assert from 'node:assert/strict';
import themuse, { normalizeMuseJob } from '../../sources/providers/themuse.mjs';

const row = (n, over = {}) => ({
  name: `ML Engineer ${n}`,
  refs: { landing_page: `https://www.themuse.com/jobs/acme/ml-engineer-${n}` },
  company: { name: 'Acme' },
  locations: [{ name: 'New York, NY' }],
  ...over,
});
const page = (results, page_count = 1) => ({ results, page_count });

function mockCtx(pages) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const n = Number(new URL(url).searchParams.get('page'));
      const p = pages[n];
      if (p instanceof Error) throw p;
      return p;
    },
  };
}

test('normalizeMuseJob maps fields and drops broken rows', () => {
  assert.deepEqual(normalizeMuseJob(row(1)), {
    title: 'ML Engineer 1',
    url: 'https://www.themuse.com/jobs/acme/ml-engineer-1',
    company: 'Acme',
    location: 'New York, NY',
  });
  // fallbacks: no company → "The Muse"; no locations → ''
  assert.deepEqual(normalizeMuseJob(row(2, { company: null, locations: [] })), {
    title: 'ML Engineer 2',
    url: 'https://www.themuse.com/jobs/acme/ml-engineer-2',
    company: 'The Muse',
    location: '',
  });
  for (const bad of [null, 'x', {}, row(3, { name: ' ' }), row(4, { refs: {} }), row(5, { refs: { landing_page: 'not-a-url' } })]) {
    assert.equal(normalizeMuseJob(bad), null);
  }
});

test('fetch walks page_count pages with redirect:error and jobs keep their own company', async () => {
  const ctx = mockCtx([page([row(1)], 3), page([row(2, { company: { name: 'Globex' } })], 3), page([row(3)], 3)]);
  const jobs = await themuse.fetch({ name: 'The Muse Board' }, ctx);
  assert.deepEqual(ctx.calls.map(c => c.url), [
    'https://www.themuse.com/api/public/jobs?page=0',
    'https://www.themuse.com/api/public/jobs?page=1',
    'https://www.themuse.com/api/public/jobs?page=2',
  ]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  assert.deepEqual(jobs.map(j => j.company), ['Acme', 'Globex', 'Acme']);
});

test('entry max_pages caps the walk', async () => {
  const ctx = mockCtx([page([row(1)], 500), page([row(2)], 500)]);
  const jobs = await themuse.fetch({ max_pages: 2 }, ctx);
  assert.equal(ctx.calls.length, 2);
  assert.equal(jobs.length, 2);
});

test('page 0 failure throws; a later bad page truncates instead of discarding', async () => {
  await assert.rejects(themuse.fetch({}, mockCtx([new Error('boom')])), /boom/);
  await assert.rejects(themuse.fetch({}, mockCtx([{ nope: true }])), /unexpected API response/);

  const ctx = mockCtx([page([row(1)], 3), { nope: true }, page([row(3)], 3)]);
  const jobs = await themuse.fetch({}, ctx);
  assert.equal(jobs.length, 1); // truncated after page 0
});

test('inline JD html is stripped into description', () => {
  const j = normalizeMuseJob(row(1, { contents: '<p>Build &amp; ship <b>ML</b> models</p>' }));
  assert.equal(j.description, 'Build & ship ML models');
  assert.equal('description' in normalizeMuseJob(row(2)), false);
});
