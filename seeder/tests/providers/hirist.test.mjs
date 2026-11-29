import test from 'node:test';
import assert from 'node:assert/strict';
import hirist, { parseHiristJobs, cleanTitle } from '../../sources/providers/hirist.mjs';

const row = (id, over = {}) => ({
  id,
  title: `TechCo - Senior Backend Engineer ${id}`,
  companyData: { companyName: 'TechCo' },
  locations: [{ name: 'Bengaluru' }],
  createdTimeMs: 1794481247000,
  workFromHome: 0,
  ...over,
});

function mockCtx({ pages = [] } = {}) {
  const calls = [];
  const reply = (v) => { if (v instanceof Error) throw v; return v; };
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const m = url.match(/page=(\d+)/);
      const pageIdx = m ? Number(m[1]) : 0;
      return reply(pages[pageIdx] || { data: [], hasMore: false });
    },
  };
}

test('id, detect and title cleaner', () => {
  assert.equal(hirist.id, 'hirist');
  assert.equal(hirist.detect({ provider: 'hirist' }).url, 'https://www.hirist.tech');
  assert.equal(hirist.detect({ careers_url: 'https://www.hirist.tech/c/it-jobs' }).url, 'https://www.hirist.tech');
  assert.equal(hirist.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(hirist.detect(null), null);

  assert.equal(cleanTitle('Rakuten - Tech Lead', 'Rakuten'), 'Tech Lead');
  assert.equal(cleanTitle('Principal Engineer', 'Rakuten'), 'Principal Engineer');
  assert.equal(cleanTitle(null, 'Rakuten'), '');
});

test('normalizes jobs; strips company prefix and maps location/date/workMode', () => {
  const jobs = parseHiristJobs([
    row(1001),
    row(1001), // duplicate
    row(1002, { title: '   ' }), // empty title
    row(1003, { workFromHome: 1, locations: [{ name: 'Remote' }] }),
    row(1004, { companyData: null, locations: [] }),
    null,
  ], 'DefaultCo');

  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs[0], {
    title: 'Senior Backend Engineer 1001',
    url: 'https://www.hirist.tech/j/1001.html',
    company: 'TechCo',
    location: 'Bengaluru',
    postedAt: 1794481247000,
  });

  assert.equal(jobs[1].workMode, 'remote');
  assert.equal(jobs[1].location, 'Remote');

  assert.equal(jobs[2].company, 'DefaultCo');
  assert.equal(jobs[2].location, '');
});

test('empty body is an empty board; non-array throws', () => {
  assert.deepEqual(parseHiristJobs(null), []);
  assert.deepEqual(parseHiristJobs([]), []);
  assert.throws(() => parseHiristJobs({ invalid: 'object' }), /expected array of jobs/);
});

test('fetch: sends version: 2 header, handles pagination and redirect:error', async () => {
  const ctx = mockCtx({
    pages: [
      { data: [row(1)], hasMore: true },
      { data: [row(2)], hasMore: false },
    ],
  });

  const jobs = await hirist.fetch({ provider: 'hirist', max_pages: 5 }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.calls[0].opts.headers.version, '2');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(ctx.calls[1].opts.headers.version, '2');
  assert.equal(ctx.calls[1].opts.redirect, 'error');
});
