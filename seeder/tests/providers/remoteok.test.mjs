import test from 'node:test';
import assert from 'node:assert/strict';
import remoteok from '../../sources/providers/remoteok.mjs';

// Real feeds lead with this metadata object (no position/url) — must be skipped.
const LEGAL = { last_updated: 1791551358, legal: 'API Terms of Service: Please link back...' };

const row = (n, over = {}) => ({
  position: `DevOps Engineer ${n}`,
  url: `https://remoteok.com/remote-jobs/${n}`,
  company: 'Acme',
  location: 'Worldwide',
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

test('fetch skips the leading legal-notice object and normalizes rows', async () => {
  const ctx = mockCtx([LEGAL, row(1), row(2, { company: 'Globex' })]);
  const jobs = await remoteok.fetch({ name: 'RemoteOK Board' }, ctx);
  assert.deepEqual(ctx.calls, [{ url: 'https://remoteok.com/api', opts: { redirect: 'error' } }]);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'DevOps Engineer 1',
    url: 'https://remoteok.com/remote-jobs/1',
    company: 'Acme',
    location: 'Worldwide',
  });
  // jobs carry their own company, not the board entry's name
  assert.equal(jobs[1].company, 'Globex');
});

test('drops broken rows; company falls back to the entry name', async () => {
  const ctx = mockCtx([LEGAL, row(1, { company: '', location: 7 }), row(2, { position: ' ' }), row(3, { url: 'nope' }), null]);
  const jobs = await remoteok.fetch({ name: 'RemoteOK Board' }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].company, 'RemoteOK Board');
  assert.equal(jobs[0].location, '');
});

test('non-array response throws', async () => {
  await assert.rejects(remoteok.fetch({}, mockCtx({ jobs: [] })), /expected a JSON array/);
  await assert.rejects(remoteok.fetch({}, mockCtx(null)), /expected a JSON array/);
});

test('inline JD html is stripped into description', async () => {
  const ctx = mockCtx([LEGAL, row(1, { description: '<p>Terraform &amp; <b>AWS</b></p>' }), row(2)]);
  const jobs = await remoteok.fetch({}, ctx);
  assert.equal(jobs[0].description, 'Terraform & AWS');
  assert.equal('description' in jobs[1], false);
});
