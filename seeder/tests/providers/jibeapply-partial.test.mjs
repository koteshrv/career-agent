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

test('jibeapply asks for 100 per page so max_pages 80 still covers 809 jobs (Keysight)', async () => {
  const urls = [];
  const ctx = {
    fetchJson: async u => {
      urls.push(u);
      const page = Number(new URL(u).searchParams.get('page') || 1);
      const n = Math.max(0, Math.min(100, 809 - (page - 1) * 100));
      return { totalCount: 809, jobs: Array.from({ length: n }, (_, i) => job((page - 1) * 100 + i)) };
    },
  };
  const jobs = await jibeapply.fetch({ name: 'K', careers_url: 'https://jobs.k.com/jobs', api: 'https://jobs.k.com/api/jobs', max_pages: 80 }, ctx);
  assert.equal(jobs.length, 809);
  assert.equal(jobs.truncated, false);
  assert.equal(urls.length, 9);
  assert.ok(urls.every(u => new URL(u).searchParams.get('limit') === '100'));
});
