import test from 'node:test';
import assert from 'node:assert/strict';
import turbohire, { parseTenant, parseTurbohireResponse } from '../../sources/providers/turbohire.mjs';

const ORG = '11111111-2222-3333-4444-555555555555';
const ENTRY = { name: 'Acme', careers_url: `https://acme.turbohire.co/dashboardv2?orgId=${ORG}&type=0` };

const row = (n, over = {}) => ({
  JobId: `00000000-0000-0000-0000-00000000000${n}`,
  JobIdObfuscated: `tok%2F${n}_x`, // already percent-encoded, as the API sends it
  JobCode: `AC-${n}`,
  JobTitle: ` Engineer ${n} `,
  PublishedDate: '2026-01-02T03:04:05.0824092Z',
  Location: JSON.stringify([{ Address: 'Pune, Maharashtra, India', PlaceId: null }, { Address: 'Remote' }]),
  JobDescV2: '<p>Build <strong>things</strong> &amp; ship.</p>',
  CreatedByEmail: 'recruiter@example.com',
  CreatedByName: 'Rita Recruiter',
  ...over,
});
const listing = (rows, Total = rows.length) => ({ Total, Result: rows });

// Mock transport: records every call, replies from a queue, never waits.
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
const TOKEN = { access_token: 'anon-token', expires_in: 3600 };

test('id, detect and tenant parsing', () => {
  assert.equal(turbohire.id, 'turbohire');
  assert.deepEqual(parseTenant(ENTRY.careers_url), { tenant: 'acme', orgId: ORG });
  assert.deepEqual(parseTenant(`https://acme.turbohire.co/careerpage/${ORG.toUpperCase()}`), { tenant: 'acme', orgId: ORG });
  assert.match(turbohire.detect(ENTRY).url, /orgId=11111111-2222-3333-4444-555555555555&pageType=0$/);

  for (const bad of [
    `http://acme.turbohire.co/careerpage/${ORG}`,           // not https
    `https://acme.turbohire.co.evil.example/careerpage/${ORG}`, // untrusted host
    `https://api.turbohire.co/careerpage/${ORG}`,            // not a tenant site
    'https://acme.turbohire.co/dashboardv2',                  // no org GUID
    'not a url', null, undefined, 42,
  ]) assert.equal(turbohire.detect({ careers_url: bad }), null, String(bad));
  assert.equal(turbohire.detect(null), null);
});

test('normalizes a row and never emits recruiter fields', () => {
  const { jobs, total } = parseTurbohireResponse(listing([row(1)]), 'Acme', 'acme');
  assert.equal(total, 1);
  assert.deepEqual(jobs, [{
    title: 'Engineer 1',
    url: 'https://acme.turbohire.co/job/publicjobs/tok%2F1_x', // not double-encoded
    company: 'Acme',
    location: 'Pune, Maharashtra, India | Remote',
    postedAt: Date.parse('2026-01-02T03:04:05.082Z'),
    description: 'Build things & ship.',
  }]);
  assert.doesNotMatch(JSON.stringify(jobs), /recruiter|Rita/i);
});

test('drops rows without a title or URL token; bad date, location and description degrade', () => {
  const { jobs } = parseTurbohireResponse(listing([
    row(1, { JobTitle: '  ' }),
    row(2, { JobIdObfuscated: null }),
    row(3, { JobIdObfuscated: '\uD800' }),
    null,
    row(4, { PublishedDate: 'not a date', Location: '{broken', JobDescV2: null }),
    row(5, { JobIdObfuscated: 'raw/5+x', Location: [{ Address: 'Delhi' }] }),
  ]), 'Acme', 'acme');
  assert.deepEqual(jobs, [
    { title: 'Engineer 4', url: 'https://acme.turbohire.co/job/publicjobs/tok%2F4_x', company: 'Acme', location: '', postedAt: undefined },
    { title: 'Engineer 5', url: 'https://acme.turbohire.co/job/publicjobs/raw%2F5%2Bx', company: 'Acme', location: 'Delhi', postedAt: jobs[1].postedAt, description: jobs[1].description },
  ]);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  for (const empty of [null, {}, listing([]), { Total: 0, Result: null }]) {
    assert.deepEqual(parseTurbohireResponse(empty, 'Acme', 'acme').jobs, []);
  }
  assert.throws(() => parseTurbohireResponse({ somethingElse: 1 }, 'Acme', 'acme'), /somethingElse/);
  assert.throws(() => parseTurbohireResponse({ Total: 1, Result: 'nope' }, 'Acme', 'acme'), /array/);
});

test('fetch: token then one listing POST, public pageType only, redirect:error on both', async () => {
  const ctx = mockCtx([TOKEN, listing([row(1), row(2)])]);
  const jobs = await turbohire.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(ctx.calls.length, 2);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');

  const [tok, list] = ctx.calls;
  assert.equal(tok.url, 'https://api.turbohire.co/api/token/noauth');
  assert.equal(tok.opts.headers.referer, 'https://acme.turbohire.co/');
  assert.equal(tok.opts.headers.origin, 'https://acme.turbohire.co');
  assert.equal(list.url, `https://api.turbohire.co/api/careerpagev2/filteredjobs?orgId=${ORG}&pageType=0`);
  assert.equal(list.opts.method, 'POST');
  assert.equal(list.opts.headers.authorization, 'Bearer anon-token');
  assert.equal(JSON.parse(list.opts.body).Keyword, '');
});

test('pageType cannot be changed from the entry', async () => {
  const ctx = mockCtx([TOKEN, listing([])]);
  await turbohire.fetch({
    ...ENTRY,
    careers_url: `https://acme.turbohire.co/dashboardv2?orgId=${ORG}&type=1&pageType=1`,
    pageType: 1,
    turbohire: { pageType: 2 },
  }, ctx);
  assert.equal(new URL(ctx.calls[1].url).searchParams.getAll('pageType').join(), '0');
});

test('a careers_url that is not a tenant page throws before any request', async () => {
  const ctx = mockCtx([]);
  await assert.rejects(turbohire.fetch({ name: 'Acme', careers_url: 'https://evil.example/careerpage/' + ORG }, ctx), /careers_url/);
  assert.equal(ctx.calls.length, 0);
});

test('an empty board is 0 jobs, a token reply without access_token throws', async () => {
  assert.deepEqual(await turbohire.fetch(ENTRY, mockCtx([TOKEN, listing([])])), []);
  const ctx = mockCtx([{ error: 'nope' }]);
  await assert.rejects(turbohire.fetch(ENTRY, ctx), /access_token/);
  assert.equal(ctx.calls.length, 1);
});

test('warns when the source reports more than it returned', async () => {
  const warnings = [];
  const orig = console.warn;
  console.warn = m => warnings.push(m);
  try {
    await turbohire.fetch(ENTRY, mockCtx([TOKEN, listing([row(1)], 50)]));
    await turbohire.fetch(ENTRY, mockCtx([TOKEN, listing([row(1)], 1)]));
  } finally { console.warn = orig; }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /reports 50 jobs but returned 1/);
});

test('probe: two requests under ctx.maxPages 1 and a rejection propagates unwrapped', async () => {
  const ctx = mockCtx([TOKEN, listing([row(1)])], { maxPages: 1 });
  await turbohire.fetch(ENTRY, ctx);
  assert.equal(ctx.calls.length, 2); // token + exactly one list request

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(turbohire.fetch(ENTRY, mockCtx([TOKEN, boom], { maxPages: 1 })), e => e === boom);
});
