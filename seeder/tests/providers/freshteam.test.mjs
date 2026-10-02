import test from 'node:test';
import assert from 'node:assert/strict';
import freshteam, { parseFreshteamJobs, resolveOrigin } from '../../sources/providers/freshteam.mjs';

const ORIGIN = 'https://acme.freshteam.com';
const row = (slug, over = {}) => ({
  title: `Designer ${slug}`, url: `${ORIGIN}/jobs/${slug}/designer`, description: '<p>Draw &amp; ship</p>',
  created_at: '2026-01-02T03:04:05.000Z', branch_id: 11, deleted: false, remote: false, ...over,
});
const feed = (jobs) => ({ jobs, branches: [{ id: 11, location: 'Pune, India', city: 'Pune' }], job_roles: [] });
const entry = { name: 'Acme', careers_url: `${ORIGIN}/jobs` };

test('id, detect and tenant allowlist', () => {
  assert.equal(freshteam.id, 'freshteam');
  assert.equal(freshteam.detect(entry).url, `${ORIGIN}/jobs`);
  assert.equal(resolveOrigin({ careers_url: 'https://ACME.freshteam.com' }), ORIGIN);
  for (const bad of [null, {}, { careers_url: 'http://acme.freshteam.com/jobs' }, { careers_url: 'https://acme.freshteam.com.evil.example/jobs' }, { careers_url: 'https://www.freshteam.com/' }, { careers_url: 'https://acme.freshteam.com:444/' }, { careers_url: 'nope' }, { careers_url: 3 }]) {
    assert.equal(freshteam.detect(bad), null);
  }
});

test('normalizes rows: branch location, remote flag, description', () => {
  const jobs = parseFreshteamJobs(feed([row('a1'), row('a2', { remote: true }), row('a3', { branch_id: 999, created_at: 'bad' })]), 'Acme', ORIGIN);
  assert.deepEqual(jobs[0], {
    title: 'Designer a1', url: `${ORIGIN}/jobs/a1/designer`, company: 'Acme', location: 'Pune, India',
    postedAt: Date.parse('2026-01-02T03:04:05.000Z'), description: 'Draw & ship',
  });
  assert.equal(jobs[1].location, 'Pune, India (Remote)');
  assert.equal(jobs[2].location, '');
  assert.equal(jobs[2].postedAt, undefined);
});

test('drops deleted, untitled, duplicate and off-tenant rows', () => {
  const jobs = parseFreshteamJobs(feed([
    row('a1'), row('a1'), row('a2', { deleted: true }), row('a3', { title: ' ' }), null,
    row('a4', { url: 'https://evil.example/jobs/a4/x' }), row('a5', { url: undefined }),
  ]), 'Acme', ORIGIN);
  assert.equal(jobs.length, 1);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseFreshteamJobs(null, 'Acme', ORIGIN), []);
  assert.deepEqual(parseFreshteamJobs({ jobs: null }, 'Acme', ORIGIN), []);
  assert.throws(() => parseFreshteamJobs({ error: 'x' }, 'Acme', ORIGIN), /error/);
});

test('fetch makes one request with redirect:error; rejections propagate; bad tenant never fetches', async () => {
  const calls = [];
  const ctx = { sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return feed([row('a1')]); } };
  assert.equal((await freshteam.fetch(entry, ctx)).length, 1);
  assert.equal(calls[0].url, `${ORIGIN}/hire/widgets/jobs.json`);
  assert.equal(calls[0].opts.redirect, 'error');

  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(freshteam.fetch(entry, { sleep: async () => {}, fetchJson: async () => { throw boom; } }), (e) => e === boom);
  calls.length = 0;
  await assert.rejects(freshteam.fetch({ name: 'Acme', careers_url: 'https://evil.example/jobs' }, ctx), /cannot derive/);
  assert.equal(calls.length, 0);
});
