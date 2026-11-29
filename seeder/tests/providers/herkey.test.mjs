import test from 'node:test';
import assert from 'node:assert/strict';
import herkey, { parseHerKeyJobs, mapWorkMode } from '../../sources/providers/herkey.mjs';

const row = (id, over = {}) => ({
  id,
  title: `Job Title ${id}`,
  company_name: 'TechCo',
  location_name: 'Bengaluru',
  created_on: '2026-11-13 10:00:00',
  work_mode: 'work_from_home',
  responsibilities: 'Build apps',
  requirements: 'Node.js experience',
  ...over,
});

function mockCtx({ session = { body: { session_id: 'test-token-xyz' } }, pages = [] } = {}) {
  const calls = [];
  const reply = (v) => { if (v instanceof Error) throw v; return v; };
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      if (url.includes('generate-session')) return reply(session);
      const m = url.match(/page_no=(\d+)/);
      const pageIdx = m ? Number(m[1]) - 1 : 0;
      return reply(pages[pageIdx] || { body: [], pagination: { has_next: false } });
    },
  };
}

test('id, detect and mapping', () => {
  assert.equal(herkey.id, 'herkey');
  assert.equal(herkey.detect({ provider: 'herkey' }).url, 'https://www.herkey.com/jobs');
  assert.equal(herkey.detect({ careers_url: 'https://www.herkey.com/jobs' }).url, 'https://www.herkey.com/jobs');
  assert.equal(herkey.detect({ careers_url: 'https://example.com' }), null);
  assert.equal(herkey.detect(null), null);

  assert.equal(mapWorkMode('work_from_home'), 'remote');
  assert.equal(mapWorkMode('hybrid'), 'hybrid');
  assert.equal(mapWorkMode('work_from_office'), 'onsite');
  assert.equal(mapWorkMode('unknown'), undefined);
});

test('normalizes jobs; skips empty titles and duplicates', () => {
  const jobs = parseHerKeyJobs([
    row(1),
    row(1), // duplicate
    row(2, { title: '' }), // empty title
    row(3, { location_name: 'Any', redirect_url: 'https://external.example.com/job/3' }),
    null,
  ], 'DefaultCo');

  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Job Title 1',
    url: 'https://www.herkey.com/jobs/1',
    company: 'TechCo',
    location: 'Bengaluru',
    postedAt: Date.parse('2026-11-13T10:00:00+05:30'),
    workMode: 'remote',
    description: 'Build apps Node.js experience',
  });

  assert.equal(jobs[1].url, 'https://external.example.com/job/3');
  assert.equal(jobs[1].location, '');
});

test('empty body is an empty board; non-array throws', () => {
  assert.deepEqual(parseHerKeyJobs(null), []);
  assert.deepEqual(parseHerKeyJobs([]), []);
  assert.throws(() => parseHerKeyJobs({ invalid: 'object' }), /expected jobs array/);
});

test('fetch: generates session then fetches jobs with authorization and redirect:error', async () => {
  const ctx = mockCtx({
    pages: [
      { body: [row(101)], pagination: { has_next: true } },
      { body: [row(102)], pagination: { has_next: false } },
    ],
  });

  const jobs = await herkey.fetch({ provider: 'herkey', max_pages: 5 }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 3);
  assert.equal(ctx.calls[0].url, 'https://api-prod.herkey.com/api/v1/herkey/generate-session');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(ctx.calls[1].opts.headers.authorization, 'Token test-token-xyz');
  assert.equal(ctx.calls[1].opts.redirect, 'error');
  assert.equal(ctx.calls[2].opts.headers.authorization, 'Token test-token-xyz');
});

test('fetch: fails loud if generate-session fails', async () => {
  const badSession = mockCtx({ session: { body: {} } });
  await assert.rejects(
    herkey.fetch({ provider: 'herkey' }, badSession),
    /failed to obtain session token/,
  );
});
