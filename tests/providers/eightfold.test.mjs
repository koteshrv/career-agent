import test from 'node:test';
import assert from 'node:assert/strict';
import eightfold, {
  buildPcsxUrl,
  parsePcsxResponse,
  resolveTenant,
} from '../../sources/providers/eightfold.mjs';

const classicRow = (id, over = {}) => ({
  id,
  name: `Engineer ${id}`,
  location: 'Pune, India',
  t_create: 1_700_000_000,
  canonicalPositionUrl: `https://talent.acme.example/careers/job/${id}`,
  ...over,
});
const pcsxRow = (id, over = {}) => ({
  id,
  name: `Engineer ${id}`,
  locations: ['Pune, India', 'Remote'],
  postedTs: 1_700_000_000,
  creationTs: 1_600_000_000,
  positionUrl: `/careers/job/${id}`,
  ...over,
});
const pcsxPage = (rows, count) => ({ data: { positions: rows, count } });
const rows = (from, n, make) => Array.from({ length: n }, (_, i) => make(from + i));

const pcsxRefusal = () => Object.assign(new Error('HTTP 403 Forbidden'), {
  status: 403,
  body: '{"message": "Not authorized for PCSX"}',
});

// Mock transport: records every call, replies from a queue, never waits.
// The classic API goes through fetchJson, PCSX through fetchResponse (it needs
// the Set-Cookie header); both draw from the same queue.
function mockCtx(replies, { cookies = ['_vs=abc; Domain=eightfold.ai; Secure', '_vscid=0; Path=/'] } = {}) {
  const calls = [];
  const sleeps = [];
  const take = (url, opts) => {
    calls.push({ url, opts });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return {
    calls,
    sleeps,
    sleep: async (ms) => { sleeps.push(ms); },
    fetchJson: async (url, opts) => take(url, opts),
    fetchResponse: async (url, opts) => new Response(JSON.stringify(take(url, opts)), {
      headers: cookies.map((c) => ['set-cookie', c]),
    }),
  };
}

const ENTRY = { name: 'Acme', careers_url: 'https://acme.eightfold.ai/careers?domain=acme.example' };

test('classic tenant: unchanged — pages /api/apply/v2/jobs and never touches PCSX', async () => {
  const ctx = mockCtx([
    { positions: rows(1, 10, classicRow), count: 12 },
    { positions: rows(11, 2, classicRow), count: 12 },
  ]);
  const jobs = await eightfold.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 12);
  assert.deepEqual(jobs[0], {
    title: 'Engineer 1',
    url: 'https://talent.acme.example/careers/job/1',
    company: 'Acme',
    location: 'Pune, India',
    postedAt: 1_700_000_000_000,
  });
  assert.deepEqual(ctx.calls.map((c) => c.url), [
    'https://acme.eightfold.ai/api/apply/v2/jobs?domain=acme.example&start=0&num=10',
    'https://acme.eightfold.ai/api/apply/v2/jobs?domain=acme.example&start=10&num=10',
  ]);
  assert.deepEqual(ctx.sleeps, [150]);
  assert.ok(ctx.calls.every((c) => c.opts.redirect === 'error'));
});

test('classic tenant: a 403 that is not the PCSX refusal still throws', async () => {
  const waf = Object.assign(new Error('HTTP 403 Forbidden'), { status: 403, body: 'Access denied' });
  const ctx = mockCtx([waf]);
  await assert.rejects(eightfold.fetch(ENTRY, ctx), /HTTP 403/);
  assert.equal(ctx.calls.length, 1);
});

test('PCSX fallback: 403 "Not authorized for PCSX" switches to /api/pcsx/search, paced', async () => {
  const ctx = mockCtx([
    pcsxRefusal(),
    pcsxPage(rows(1, 10, pcsxRow), 13),
    pcsxPage([pcsxRow(10), pcsxRow(11), pcsxRow(12), pcsxRow(13)], 13), // 10 repeats: board shifted
  ]);
  const jobs = await eightfold.fetch({ ...ENTRY, eightfold: { location: ' India ' } }, ctx);
  assert.equal(jobs.length, 13);
  assert.deepEqual(jobs[0], {
    title: 'Engineer 1',
    url: 'https://acme.eightfold.ai/careers/job/1',
    company: 'Acme',
    location: 'Pune, India · Remote',
    postedAt: 1_700_000_000_000,
  });
  assert.deepEqual(ctx.calls.slice(1).map((c) => c.url), [
    'https://acme.eightfold.ai/api/pcsx/search?domain=acme.example&query=&location=India&start=0&sort_by=timestamp',
    'https://acme.eightfold.ai/api/pcsx/search?domain=acme.example&query=&location=India&start=10&sort_by=timestamp',
  ]);
  assert.deepEqual(ctx.sleeps, [250]);
  assert.ok(ctx.calls.every((c) => c.opts.redirect === 'error'));
  // The visitor cookie set by page 0 is replayed on the following pages.
  assert.equal(ctx.calls[1].opts.headers.Cookie, undefined);
  assert.equal(ctx.calls[2].opts.headers.Cookie, '_vs=abc; _vscid=0');
});

test('PCSX: with a cookie, every page is fetched exactly once across the workers', async () => {
  const ctx = mockCtx([
    pcsxRefusal(),
    ...[0, 1, 2, 3, 4].map((i) => pcsxPage(rows(i * 10 + 1, i === 4 ? 3 : 10, pcsxRow), 43)),
  ]);
  const jobs = await eightfold.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 43);
  assert.deepEqual(
    ctx.calls.slice(1).map((c) => Number(new URL(c.url).searchParams.get('start'))).sort((a, b) => a - b),
    [0, 10, 20, 30, 40],
  );
});

test('PCSX: no Set-Cookie visible -> one slow worker, no Cookie header', async () => {
  const ctx = mockCtx([
    pcsxRefusal(),
    pcsxPage(rows(1, 10, pcsxRow), 25),
    pcsxPage(rows(11, 10, pcsxRow), 25),
    pcsxPage(rows(21, 5, pcsxRow), 25),
  ], { cookies: [] });
  const jobs = await eightfold.fetch(ENTRY, ctx);
  assert.equal(jobs.length, 25);
  assert.deepEqual(ctx.sleeps, [2000, 2000]);
  assert.deepEqual(ctx.calls.slice(1).map((c) => new URL(c.url).searchParams.get('start')), ['0', '10', '20']);
  assert.ok(ctx.calls.every((c) => c.opts.headers.Cookie === undefined));
});

test('PCSX: a 429 is retried, and max_pages bounds the loop', async () => {
  const limited = Object.assign(new Error('HTTP 429'), { status: 429 });
  const ctx = mockCtx([
    pcsxRefusal(),
    pcsxPage(rows(1, 10, pcsxRow), 500),
    limited,
    pcsxPage(rows(11, 10, pcsxRow), 500),
    pcsxPage(rows(21, 10, pcsxRow), 500),
  ]);
  const jobs = await eightfold.fetch({ ...ENTRY, max_pages: 2 }, ctx);
  assert.equal(jobs.length, 20);
  assert.equal(ctx.calls.length, 4); // refusal + page 0 + 429 + page 1
});

test('PCSX: branded careers_url (api pins the tenant host) becomes the job-link base', async () => {
  const ctx = mockCtx([pcsxRefusal(), pcsxPage([pcsxRow(7)], 1)]);
  const jobs = await eightfold.fetch({
    name: 'Acme',
    api: 'https://acme.eightfold.ai/careers?domain=acme.example',
    careers_url: 'https://careers.acme.example/careers',
    domain: 'big-tech', // providers.json category, not an Eightfold domain
  }, ctx);
  assert.equal(jobs[0].url, 'https://careers.acme.example/careers/job/7');
  assert.ok(ctx.calls.every((c) => new URL(c.url).hostname === 'acme.eightfold.ai'));
  assert.ok(ctx.calls.every((c) => new URL(c.url).searchParams.get('domain') === 'acme.example'));
});

test('resolveTenant: category-style domain is ignored, dotted / eightfold.domain override', () => {
  const url = 'https://acme.eightfold.ai/careers?domain=acme.example';
  assert.equal(resolveTenant({ careers_url: url, domain: 'big-tech' }).domain, 'acme.example');
  assert.equal(resolveTenant({ careers_url: url, domain: 'other.example' }).domain, 'other.example');
  assert.equal(resolveTenant({ careers_url: url, domain: 'big-tech', eightfold: { domain: 'x.example' } }).domain, 'x.example');
  assert.equal(resolveTenant({ careers_url: 'https://careers.acme.example/careers' }), null);
});

test('parsePcsxResponse: defensive parsing and off-site positionUrl', () => {
  const base = 'https://acme.eightfold.ai';
  for (const bad of [null, {}, { data: null }, { data: { positions: 'x' } }]) {
    assert.deepEqual(parsePcsxResponse(bad, base, 'Acme'), []);
  }
  const jobs = parsePcsxResponse(pcsxPage([
    null,
    pcsxRow(1, { name: '  ' }),
    pcsxRow(2, { id: null }),
    pcsxRow(3, { positionUrl: '//evil.example/x', postedTs: 'nope', creationTs: 1_600_000_000 }),
    pcsxRow(4, { positionUrl: undefined, postedTs: null, creationTs: null, locations: null }),
  ], 5), base, 'Acme');
  assert.deepEqual(jobs, [
    { title: 'Engineer 3', url: 'https://acme.eightfold.ai/careers/job/3', company: 'Acme', location: 'Pune, India · Remote', postedAt: 1_600_000_000_000 },
    { title: 'Engineer 4', url: 'https://acme.eightfold.ai/careers/job/4', company: 'Acme', location: '' },
  ]);
});

test('buildPcsxUrl', () => {
  assert.equal(
    buildPcsxUrl({ host: 'acme.eightfold.ai', domain: 'acme.example' }, 20, 'New York'),
    'https://acme.eightfold.ai/api/pcsx/search?domain=acme.example&query=&location=New+York&start=20&sort_by=timestamp',
  );
});
