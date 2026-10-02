import test from 'node:test';
import assert from 'node:assert/strict';
import infogain, { parseInfogainResponse } from '../../sources/providers/infogain.mjs';

const row = (id, over = {}) => ({
  JobId: id,
  Role: `Engineer ${id}`,
  displayLocation: 'India',
  displaySubLocation: 'Springfield',
  JobSummary: 'Build widgets.\r\nWork with ExampleCo teams.',
  PostedON: '2026-03-23T11:41:00.84',
  ...over,
});
const page = (rows, currentPage = 1, totalPages = 1) => ({ data: { jobs: rows, pagination: { currentPage, totalPages } } });

function mockCtx(replies) {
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
  };
}
const auth = () => [{ success: true, apiCode: 'code-1' }, { success: true, token: 'tok-1' }];

test('id and explicit-only detect', () => {
  assert.equal(infogain.id, 'infogain');
  assert.ok(infogain.detect({ provider: 'infogain' })?.url);
  assert.equal(infogain.detect({ careers_url: 'https://career.tenarai.com/opportunities' }), null);
  assert.equal(infogain.detect(null), null);
});

test('normalizes a row: job URL from id, "city, country", epoch date, text description', () => {
  const { jobs } = parseInfogainResponse(page([row(7)]), 'Acme');
  assert.equal(jobs.length, 1);
  assert.deepEqual({ ...jobs[0], description: undefined, postedAt: undefined }, {
    title: 'Engineer 7', url: 'https://career.tenarai.com/job/7', company: 'Acme',
    location: 'Springfield, India', postedAt: undefined, description: undefined,
  });
  assert.equal(jobs[0].postedAt, Date.parse('2026-03-23T11:41:00.84'));
  assert.match(jobs[0].description, /Build widgets/);
});

test('a comma-packed city list is spaced out', () => {
  const { jobs } = parseInfogainResponse(page([row(5, { displaySubLocation: 'Springfield,Shelbyville' })]), 'Acme');
  assert.equal(jobs[0].location, 'Springfield, Shelbyville, India');
});

test('bad rows are dropped, bad dates and empty summaries are tolerated', () => {
  const { jobs, rows } = parseInfogainResponse(page([
    row(1, { Role: ' ' }), row(null), row('\uD800'),
    row(2, { PostedON: 'nope', JobSummary: '', displaySubLocation: null }),
  ]), 'Acme');
  assert.equal(rows, 4);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal('description' in jobs[0], false);
  assert.equal(jobs[0].location, 'India');
});

test('empty body or board is empty; a wrong shape throws', () => {
  assert.deepEqual(parseInfogainResponse(null, 'Acme').jobs, []);
  assert.deepEqual(parseInfogainResponse(page([]), 'Acme').jobs, []);
  assert.deepEqual(parseInfogainResponse({ data: { jobs: null } }, 'Acme').jobs, []);
  assert.throws(() => parseInfogainResponse({ message: 'x' }, 'Acme'), /infogain: expected data\.jobs, got keys \[message\]/);
});

test('fetch bootstraps a token, then pages to totalPages with redirect:error', async () => {
  const ctx = mockCtx([...auth(), page([row(1), row(2)], 1, 2), page([row(2), row(3)], 2, 2)]);
  const jobs = await infogain.fetch({ name: 'Acme', provider: 'infogain' }, ctx);
  assert.deepEqual(jobs.map(j => j.url.split('/').pop()), ['1', '2', '3']);
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(ctx.calls.length, 4);
  assert.match(ctx.calls[0].url, /\/auth\/bootstrap$/);
  assert.equal(ctx.calls[1].opts.headers['x-api-code'], 'code-1');
  assert.equal(ctx.calls[2].opts.headers.authorization, 'Bearer tok-1');
  assert.equal(JSON.parse(ctx.calls[3].opts.body).pageNumber, 2);
  assert.ok(ctx.calls.every(c => c.opts.redirect === 'error'));
});

test('an empty board returns [] without error', async () => {
  assert.deepEqual(await infogain.fetch({ name: 'Acme' }, mockCtx([...auth(), page([], 1, 0)])), []);
});

test('a missing apiCode or token throws before any listing request', async () => {
  const c1 = mockCtx([{ success: true }]);
  await assert.rejects(infogain.fetch({}, c1), /no apiCode/);
  const c2 = mockCtx([{ apiCode: 'c' }, {}]);
  await assert.rejects(infogain.fetch({}, c2), /no token/);
  assert.equal(c2.calls.length, 2);
});

test('a later page failure keeps earlier jobs; a first-page failure propagates; a probe stops at maxPages', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  const kept = await infogain.fetch({ name: 'Acme' }, mockCtx([...auth(), page([row(1)], 1, 3), boom]));
  assert.equal(kept.length, 1);
  await assert.rejects(infogain.fetch({}, mockCtx([...auth(), boom])), e => e === boom);
  const ctx = mockCtx([...auth(), page([row(1)], 1, 5)]);
  ctx.maxPages = 1;
  assert.equal((await infogain.fetch({}, ctx)).length, 1);
  assert.equal(ctx.calls.length, 3);
});
