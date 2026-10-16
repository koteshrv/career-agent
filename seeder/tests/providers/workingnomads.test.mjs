import test from 'node:test';
import assert from 'node:assert/strict';
import wn from '../../sources/providers/workingnomads.mjs';

const feed = [
  { url: 'https://www.workingnomads.com/job/go/1/', title: 'Dev', company_name: 'Lemon.io', location: 'APAC', description: '<p>Hi &amp; bye</p>', pub_date: '2026-10-15T14:12:21-04:00' },
  { url: 'ftp://x', title: 'Bad' },
  { url: 'https://www.workingnomads.com/job/go/2/', title: 'NoCo' },
];

test('real employer, board url preserved, description + postedAt mapped', async () => {
  const jobs = await wn.fetch({ name: 'WN' }, { fetchJson: async (u, o) => { assert.equal(o.redirect, 'error'); return feed; } });
  assert.equal(jobs.length, 2);
  assert.deepEqual([jobs[0].company, jobs[0].url, jobs[0].description, jobs[0].postedAt],
    ['Lemon.io', 'https://www.workingnomads.com/job/go/1/', 'Hi & bye', Date.parse('2026-10-15T14:12:21-04:00')]);
  assert.equal(jobs[1].company, 'WN');
  assert.equal(jobs[1].description, undefined);
});

test('non-array payload throws', async () => {
  await assert.rejects(wn.fetch({}, { fetchJson: async () => ({}) }), /expected a JSON array/);
});
