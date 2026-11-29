import test from 'node:test';
import assert from 'node:assert/strict';
import oracle, { parseOracleResponse } from '../../sources/providers/oraclecloud.mjs';

const req = (id) => ({ Id: String(id), Title: `Engineer ${id}`, PrimaryLocation: 'Springfield, United States', PostedDate: '2026-01-02' });
const reqs = (from, n) => Array.from({ length: n }, (_, i) => req(from + i));
// hasMore is false on every page, as some live tenants send it.
const page = (list, total) => ({ items: [{ TotalJobsCount: total, requisitionList: list }], hasMore: false });

// Mock transport: records every call, replies from a queue, never waits.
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

const ENTRY = {
  name: 'Acme',
  provider: 'oraclecloud',
  careers_url: 'https://acme.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_3',
};
const offsetOf = (call) => Number(new URL(call.url).searchParams.get('offset'));

test('normalizes a requisition', () => {
  const site = { host: 'acme.fa.em2.oraclecloud.com', lang: 'en', siteNumber: 'CX_3' };
  assert.deepEqual(parseOracleResponse(page([req(7)], 1), site, 'Acme'), [{
    title: 'Engineer 7',
    url: 'https://acme.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_3/job/7',
    company: 'Acme',
    location: 'Springfield, United States',
    postedAt: Date.parse('2026-01-02'),
  }]);
  assert.deepEqual(parseOracleResponse(null, site, 'Acme'), []);
});

test('a short page mid-list does not end the pull (200, 199, 156 of 556)', async () => {
  const ctx = mockCtx([page(reqs(1, 200), 556), page(reqs(201, 199), 556), page(reqs(401, 156), 556)]);
  const jobs = await oracle.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 555);
  assert.deepEqual(ctx.calls.map(offsetOf), [0, 200, 400]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
});

test('stops once the reported total is covered, without an extra request', async () => {
  const ctx = mockCtx([page(reqs(1, 200), 400), page(reqs(201, 200), 400)]);
  assert.equal((await oracle.fetch(ENTRY, ctx)).length, 400);
  assert.equal(ctx.calls.length, 2);
});

test('stops on an empty page when the total is missing', async () => {
  const noTotal = (list) => ({ items: [{ requisitionList: list }] });
  const ctx = mockCtx([noTotal(reqs(1, 150)), noTotal(reqs(151, 40)), noTotal([])]);
  assert.equal((await oracle.fetch(ENTRY, ctx)).length, 190);
  assert.equal(ctx.calls.length, 3);
});

test('max_pages still bounds the pull', async () => {
  const ctx = mockCtx([page(reqs(1, 200), 5000), page(reqs(201, 200), 5000)]);
  assert.equal((await oracle.fetch({ ...ENTRY, max_pages: 1 }, ctx)).length, 200);
  assert.equal(ctx.calls.length, 1);
});

test('an untrusted host throws before any request', async () => {
  const ctx = mockCtx([]);
  await assert.rejects(oracle.fetch({ name: 'Acme', careers_url: 'https://oraclecloud.com.evil.example/x' }, ctx), /cannot derive/);
  assert.equal(ctx.calls.length, 0);
});
