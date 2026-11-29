import test from 'node:test';
import assert from 'node:assert/strict';
import remotive from '../../sources/providers/remotive.mjs';

const row = (n, over = {}) => ({
  title: `Data Scientist ${n}`,
  url: `https://remotive.com/remote-jobs/data/data-scientist-${n}`,
  company_name: 'Acme',
  candidate_required_location: 'Worldwide',
  ...over,
});

function mockCtx(payload) {
  const calls = [];
  return {
    calls,
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      if (payload instanceof Error) throw payload;
      return payload;
    },
  };
}

test('fetch hits the feed once with redirect:error and normalizes rows', async () => {
  const ctx = mockCtx({ '0-legal-notice': 'link back!', jobs: [row(1), row(2, { company_name: 'Globex' })] });
  const jobs = await remotive.fetch({ name: 'Remotive Board' }, ctx);
  assert.deepEqual(ctx.calls, [{ url: 'https://remotive.com/api/remote-jobs', opts: { redirect: 'error' } }]);
  assert.deepEqual(jobs[0], {
    title: 'Data Scientist 1',
    url: 'https://remotive.com/remote-jobs/data/data-scientist-1',
    company: 'Acme',
    location: 'Worldwide',
  });
  // jobs carry their own company, not the board entry's name
  assert.equal(jobs[1].company, 'Globex');
});

test('drops rows without a title or an http(s) url; falls back to entry name for company', async () => {
  const ctx = mockCtx({ jobs: [row(1, { company_name: '', candidate_required_location: 7 }), row(2, { title: ' ' }), row(3, { url: 'nope' }), null, 'x'] });
  const jobs = await remotive.fetch({ name: 'Remotive Board' }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].company, 'Remotive Board');
  assert.equal(jobs[0].location, '');
});

test('unexpected shape throws', async () => {
  await assert.rejects(remotive.fetch({}, mockCtx({ nope: true })), /unexpected API response/);
  await assert.rejects(remotive.fetch({}, mockCtx(null)), /unexpected API response/);
});

test('inline JD html is stripped into description', async () => {
  const ctx = mockCtx({ jobs: [row(1, { description: '<p>Python &amp; <b>SQL</b></p>' }), row(2)] });
  const jobs = await remotive.fetch({}, ctx);
  assert.equal(jobs[0].description, 'Python & SQL');
  assert.equal('description' in jobs[1], false);
});
