import test from 'node:test';
import assert from 'node:assert/strict';
import jibeapply from '../../sources/providers/jibeapply.mjs';

const job = n => ({ data: { title: `T${n}`, slug: `s${n}`, full_location: 'X' } });

test('jibeapply flags a board whose paging died as truncated', async () => {
  const ctx = {
    fetchJson: async u => {
      const page = Number(new URL(u).searchParams.get('page') || 1);
      if (page >= 3) throw new Error('HTTP 429');
      return { totalCount: 6, jobs: [job(page * 10), job(page * 10 + 1)] };
    },
  };
  const jobs = await jibeapply.fetch({ name: 'X', careers_url: 'https://jobs.example.com/jobs', api: 'https://jobs.example.com/api/jobs' }, ctx);
  assert.equal(jobs.length, 4);
  assert.equal(jobs.total_reported, 6);
  assert.equal(jobs.truncated, true);
});
