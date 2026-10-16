import test from 'node:test';
import assert from 'node:assert/strict';
import hirewand, { parseHirewandResponse } from '../../sources/providers/hirewand.mjs';

const row = (id, over = {}) => ({
  _id: id,
  user_id: 7,
  title: `Engineer ${id}`,
  created_at: '2026-01-02T03:04:05Z',
  jobdetails: { location_arr: { label: null, value: ['Metropolis, Exampleshire, Freedonia'] } },
  needjson: { location: [] },
  jdText: '<p>Build <b>things</b> at Acme.</p>',
  jobURL: `https://www.hirewand.com/apply/job/detail?jid=${id}&sid=abc&src=jobpost&uid=7&cpid=1`,
  ...over,
});
const page = (requirements, matchCount = requirements.length) => ({
  status: 'success',
  jobs: { requirements, matchCount, offset: 0 },
  accountInfo: { big: 'ignored' },
  accountPreference: { big: 'ignored' },
});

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
  assert.equal(hirewand.id, 'hirewand');
  assert.ok(hirewand.detect({ provider: 'hirewand' })?.url);
  assert.equal(hirewand.detect({ careers_url: 'https://careers.example.com/tb/acme/' }), null);
  assert.equal(hirewand.detect(null), null);
});

test('normalizes a row: own jobURL, location, date, plain-text description', () => {
  const { jobs, total, rows } = parseHirewandResponse(page([row(1)], 1), 'Acme');
  assert.equal(total, 1);
  assert.equal(rows, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 1',
    url: 'https://www.hirewand.com/apply/job/detail?jid=1&sid=abc&src=jobpost&uid=7&cpid=1',
    company: 'Acme',
    location: 'Metropolis, Exampleshire, Freedonia',
    postedAt: Date.parse('2026-01-02T03:04:05Z'),
    description: 'Build things at Acme.',
  }]);
});

test('location falls back to needjson, then to empty', () => {
  const needjson = { location: [{ uniqueuiref: 'Springfield, Exampleshire, Freedonia' }] };
  const { jobs } = parseHirewandResponse(page([row(1, { jobdetails: {}, needjson }), row(2, { jobdetails: null, needjson: {} })]), 'Acme');
  assert.equal(jobs[0].location, 'Springfield, Exampleshire, Freedonia');
  assert.equal(jobs[1].location, '');
});

test('drops rows without a title or an https hirewand.com URL; bad date omitted', () => {
  const { jobs } = parseHirewandResponse(page([
    row(1, { title: ' ' }),
    row(2, { jobURL: 'https://evil.example.com/x' }),
    row(3, { jobURL: 'http://www.hirewand.com/x' }),
    row(4, { jobURL: undefined }),
    row(5, { created_at: 'nope', jdText: '' }),
  ]), 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal('description' in jobs[0], false);
});

test('empty board is []; an undocumented shape throws', () => {
  assert.deepEqual(parseHirewandResponse(null, 'Acme').jobs, []);
  assert.deepEqual(parseHirewandResponse(page([]), 'Acme').jobs, []);
  assert.throws(() => parseHirewandResponse({ status: 'x', oops: 1 }, 'Acme'), /oops/);
});

test('fetch pages by offset, sends no credentials, redirect:error', async () => {
  const full = Array.from({ length: 50 }, (_, i) => row(i + 1));
  const ctx = mockCtx([page(full, 52), page([row(900), row(901)], 52)]);
  const jobs = await hirewand.fetch({ name: 'Acme', provider: 'hirewand' }, ctx);
  assert.equal(jobs.length, 52);
  assert.equal(ctx.calls.length, 2);
  assert.match(ctx.calls[0].url, /offset=0$/);
  assert.match(ctx.calls[1].url, /offset=50$/);
  for (const c of ctx.calls) {
    assert.equal(c.opts.redirect, 'error');
    const headers = Object.keys(c.opts.headers || {}).map(h => h.toLowerCase());
    assert.deepEqual(headers.filter(h => h !== 'accept'), []);
  }
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const full = () => page(Array.from({ length: 50 }, (_, i) => row(Math.random() + i)), 1_000_000);
  const ctx = mockCtx([full(), full(), full(), full()]);
  await hirewand.fetch({ name: 'Acme', max_pages: 3 }, ctx);
  assert.equal(ctx.calls.length, 3);
});

test('probe: ctx.maxPages 1 makes one request and rejections propagate', async () => {
  const full = page(Array.from({ length: 50 }, (_, i) => row(i + 1)), 900);
  const ctx = mockCtx([full, full], { maxPages: 1 });
  await hirewand.fetch({ name: 'Acme' }, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget'), { status: 400 });
  await assert.rejects(hirewand.fetch({ name: 'Acme' }, mockCtx([boom], { maxPages: 1 })), e => e === boom);
});

test('a failure on a later page keeps the pages already collected', async () => {
  const full = page(Array.from({ length: 50 }, (_, i) => row(i + 1)), 900);
  const err = Object.assign(new Error('HTTP 502'), { status: 502 });
  const jobs = await hirewand.fetch({ name: 'Acme' }, mockCtx([full, err]));
  assert.equal(jobs.length, 50);
});
