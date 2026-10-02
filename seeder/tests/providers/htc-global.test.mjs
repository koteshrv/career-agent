import test from 'node:test';
import assert from 'node:assert/strict';
import htc, { parseHtcResponse } from '../../sources/providers/htc-global.mjs';

const row = (id, over = {}) => ({
  job_title: `Analyst ${id}`,
  requisition_number: String(id),
  location_name: 'Metropolis',
  state_name: 'Exampleshire',
  location_names_list: ['Metropolis', 'Springfield'],
  posted_date: '09/25/2026',
  job_description: 'About the Role:\nBuild <b>things</b> at Acme.',
  job_codes: ['1', '2'], // grouping noise, ignored
  ...over,
});
const board = (jobs, total = jobs.length) => ({ status: 'OK', data: { total_jobs: total, jobs } });

function mockCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

test('id and explicit-only detect', () => {
  assert.equal(htc.id, 'htc-global');
  assert.ok(htc.detect({ provider: 'htc-global' })?.url);
  assert.equal(htc.detect({ careers_url: 'https://www.htcinc.com/careers/' }), null);
  assert.equal(htc.detect(null), null);
});

test('normalizes a row: job URL from requisition, location with extras, date, teaser', () => {
  const { jobs, total } = parseHtcResponse(board([row(101)], 1), 'Acme');
  assert.equal(total, 1);
  assert.deepEqual(jobs, [{
    title: 'Analyst 101',
    url: 'https://www.htcinc.com/job-detail/?jobcode=101',
    company: 'Acme',
    location: 'Metropolis, Exampleshire (also Springfield)',
    postedAt: Date.UTC(2026, 8, 25),
    description: 'About the Role: Build things at Acme.',
  }]);
});

test('drops rows without title/id, omits bad dates and empty description', () => {
  const { jobs } = parseHtcResponse(board([
    row(1, { job_title: ' ' }),
    row(2, { requisition_number: null }),
    row('\uD800'),
    row(3, { posted_date: '13/45/2026', job_description: '' }),
  ]), 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal('description' in jobs[0], false);
});

test('empty board is []; an undocumented shape throws', () => {
  assert.deepEqual(parseHtcResponse(null, 'Acme').jobs, []);
  assert.deepEqual(parseHtcResponse(board([]), 'Acme').jobs, []);
  assert.throws(() => parseHtcResponse({ other: 1 }, 'Acme'), /other/);
});

test('fetch pulls both boards, de-duplicates by URL, redirect:error on every call', async () => {
  const ctx = mockCtx([board([row(1), row(2)]), board([row(2), row(3)])]);
  const jobs = await htc.fetch({ name: 'Acme', provider: 'htc-global' }, ctx);
  assert.deepEqual(jobs.map(j => j.title), ['Analyst 1', 'Analyst 2', 'Analyst 3']);
  assert.equal(ctx.calls.length, 2);
  assert.match(ctx.calls[0].url, /job-api-proxy\.php$/);
  assert.match(ctx.calls[1].url, /job-api-proxy-us\.php$/);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('a failing second board keeps the first; a failing first board throws', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  const jobs = await htc.fetch({ name: 'Acme' }, mockCtx([board([row(1)]), err]));
  assert.equal(jobs.length, 1);
  await assert.rejects(htc.fetch({ name: 'Acme' }, mockCtx([err])), /404/);
});

test('probe: ctx.maxPages 1 reads only the first board', async () => {
  const ctx = mockCtx([board([row(1)]), board([row(2)])], { maxPages: 1 });
  await htc.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);
});
