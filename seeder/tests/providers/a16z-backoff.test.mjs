import test from 'node:test';
import assert from 'node:assert/strict';
import a16z from '../../sources/providers/a16z-speedrun-talent.mjs';

test('429 is retried with Retry-After backoff, then succeeds', async () => {
  const sleeps = [];
  let n = 0;
  const ctx = {
    sleep: async (ms) => { sleeps.push(ms); },
    fetchJson: async () => {
      if (++n === 1) throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: '12' });
      return { jobs: [], total_pages: 1 };
    },
  };
  assert.deepEqual(await a16z.fetch({ provider: 'a16z-speedrun-talent' }, ctx), []);
  assert.equal(n, 2);
  assert.equal(sleeps[0], 12000);
});
