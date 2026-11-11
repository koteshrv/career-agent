import test from 'node:test';
import assert from 'node:assert/strict';
import phenom from '../../sources/providers/phenom.mjs';

// Phenom's deep paging is unstable (Cisco 1,285 unique of 1,460 hits per sweep): each sweep
// serves `total` rows, but some jobs repeat and others are skipped, differently every time.
// Sweep s skips every 7th row (offset by s) and pads the tail with repeats.
function flaky(total) {
  const ids = Array.from({ length: total }, (_, i) => i + 1);
  let sweep = -1;
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      const b = JSON.parse(opts.body);
      calls.push(b);
      if (b.from === 0) sweep++;
      const seq = ids.filter((_, i) => i % 7 !== sweep % 7);
      while (seq.length < total) seq.push(ids[seq.length % 50]);
      const jobs = seq.slice(b.from, b.from + b.size).map((id) => ({ jobId: String(id), title: `Job ${id}`, city: 'Pune', country: 'India' }));
      return { refineSearch: { totalHits: total, data: { jobs } } };
    },
  };
}
const ENTRY = { name: 'Acme', careers_url: 'https://careers.acme.example' };

test('phenom: a sweep that drops rows is repeated until every hit is seen', async () => {
  const ctx = flaky(1460);
  const jobs = await phenom.fetch(ENTRY, ctx);
  assert.equal(new Set(jobs.map((j) => j.url)).size, 1460);
  assert.equal(jobs.length, 1460);
  assert.equal(jobs.total_reported, 1460);
  assert.equal(jobs.truncated, false);
  assert.ok(ctx.calls.some((c) => c.sortBy === 'Most recent')); // sweeps alternate the sort
});

test('phenom: a board whose hits repeat a jobId for real stops after a sweep that adds nothing', async () => {
  // 120 hits, 100 distinct ids: every sweep serves the same 100 ids twice over
  const ctx = {
    calls: [],
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      const b = JSON.parse(opts.body);
      ctx.calls.push(b);
      const ids = Array.from({ length: 120 }, (_, i) => (i % 100) + 1).slice(b.from, b.from + b.size);
      return { refineSearch: { totalHits: 120, data: { jobs: ids.map((id) => ({ jobId: String(id), title: `Job ${id}` })) } } };
    },
  };
  const jobs = await phenom.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 100);
  assert.equal(ctx.calls.length, 4); // 2 pages, then one repeat sweep that added nothing
});

test("phenom: a probe (ctx.maxPages) never repeats sweeps", async () => {
  const ctx = flaky(1460);
  ctx.maxPages = 1;
  await phenom.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 1);
});
