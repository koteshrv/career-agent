import test from 'node:test';
import assert from 'node:assert/strict';
import mynexthire, { parseMynexthireResponse, resolveJdBaseUrl } from '../../sources/providers/mynexthire.mjs';

const row = (id, over = {}) => ({
  reqId: id,
  statusId: 3,
  reqTitle: `Engineer ${id}`,
  location: 'Bengaluru',
  locationList: [{ office: 'Bengaluru', address: 'Bengaluru' }],
  jdDisplay: 'Build things.\n\n\nShip them.',
  approvedOn: '2026-01-02T03:04:05.000+0000',
  hiringManagerName: 'Should Never Appear',
  coordinatorEmployeeMobile: '0000000000',
  ...over,
});
const list = rows => ({ requesterTitle: null, reqDetailsBOList: rows, hrXmlModel: null });
const config = jdUrl => ({
  tenantPreferencesMap: {
    career_page_url: {
      url: [
        { url: 'https://careers.example.com/#/careers/apply', pageType: 'application' },
        { url: jdUrl, pageType: 'jd' },
      ],
    },
  },
});
const BASE = 'https://acme.mynexthire.com/employer/jobs';
const decodeContext = url => JSON.parse(Buffer.from(url.split('p%3D')[1], 'base64').toString());

// Mock transport: records every call, answers by URL, never waits.
function mockCtx(replies, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const next = url.includes('details_by_shortname') ? replies.config : replies.list;
      if (next instanceof Error) throw next;
      return next;
    },
    ...extra,
  };
}

test('id and detect: tenant host or explicit provider with a tenant key', () => {
  assert.equal(mynexthire.id, 'mynexthire');
  assert.equal(
    mynexthire.detect({ careers_url: 'https://acme.mynexthire.com/employer/jobs' })?.url,
    'https://acme.mynexthire.com/employer/careers/reqlist/get',
  );
  assert.ok(mynexthire.detect({ provider: 'mynexthire', careers_url: 'https://careers.example.com', mynexthire: { tenant: 'acme' } })?.url);
  // A tenant key alone must not claim an entry the user pointed elsewhere.
  assert.equal(mynexthire.detect({ careers_url: 'https://careers.example.com', mynexthire: { tenant: 'acme' } }), null);
  assert.equal(mynexthire.detect({ careers_url: 'http://acme.mynexthire.com/employer/jobs' }), null);
  assert.equal(mynexthire.detect({ careers_url: 'https://acme.mynexthire.com.evil.example/jobs' }), null);
  assert.equal(mynexthire.detect({ careers_url: 'https://www.mynexthire.com/' }), null);
  assert.equal(mynexthire.detect({ careers_url: 'not a url' }), null);
  assert.equal(mynexthire.detect({ careers_url: 42 }), null);
  assert.equal(mynexthire.detect({}), null);
  assert.equal(mynexthire.detect(null), null);
});

test('normalizes a row: site-style JD link, inline description, no recruiter fields', () => {
  const jobs = parseMynexthireResponse(list([row(101)]), 'Acme', BASE);
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.deepEqual(Object.keys(job).sort(), ['company', 'description', 'location', 'postedAt', 'title', 'url']);
  assert.equal(job.title, 'Engineer 101');
  assert.equal(job.company, 'Acme');
  assert.equal(job.location, 'Bengaluru');
  assert.equal(job.postedAt, Date.parse('2026-01-02T03:04:05.000Z'));
  assert.equal(job.description, 'Build things. Ship them.');
  assert.ok(job.url.startsWith(`${BASE}?src%3Dcareers%26p%3D`));
  assert.deepEqual(decodeContext(job.url), {
    pageType: 'jd',
    cvSource: 'careers',
    reqId: 101,
    requester: { id: '', code: '', name: '' },
    page: 'careers',
    bufilter: -1,
    customFields: {},
  });
});

test('drops rows without a title or integer id; bad date omitted; location falls back to offices', () => {
  const jobs = parseMynexthireResponse(list([
    row(1, { reqTitle: '  ' }),
    row(null),
    row('7'),
    null,
    row(3, { approvedOn: 'not a date', location: '', locationList: [{ office: 'Pune' }, { office: 'Delhi' }], jdDisplay: null }),
  ]), 'Acme', BASE);
  assert.equal(jobs.length, 1);
  assert.equal(decodeContext(jobs[0].url).reqId, 3);
  assert.equal(jobs[0].postedAt, undefined);
  assert.equal(jobs[0].location, 'Pune | Delhi');
  assert.equal('description' in jobs[0], false);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseMynexthireResponse(null, 'Acme', BASE), []);
  assert.deepEqual(parseMynexthireResponse({}, 'Acme', BASE), []);
  assert.deepEqual(parseMynexthireResponse(list(null), 'Acme', BASE), []);
  assert.deepEqual(parseMynexthireResponse(list([]), 'Acme', BASE), []);
  assert.throws(() => parseMynexthireResponse({ somethingElse: 1 }, 'Acme', BASE), /somethingElse/);
  assert.throws(() => parseMynexthireResponse(list('nope'), 'Acme', BASE), /not an array/);
  assert.throws(() => parseMynexthireResponse([], 'Acme', BASE), /array/);
});

test('JD page URL comes from tenant config, with the board default as fallback', () => {
  assert.equal(resolveJdBaseUrl(config('https://careers.example.com/#/careers'), 'acme'), 'https://careers.example.com/#/careers');
  for (const bad of ['#', '', 'http://careers.example.com/jobs', 'javascript:alert(1)', null]) {
    assert.equal(resolveJdBaseUrl(config(bad), 'acme'), BASE);
  }
  assert.equal(resolveJdBaseUrl({}, 'acme'), BASE);
  assert.equal(resolveJdBaseUrl(null, 'acme'), BASE);
});

test('fetch: one config GET + one list POST on the tenant host, redirect:error on both', async () => {
  const ctx = mockCtx({ config: config('https://careers.example.com/#/careers'), list: list([row(1), row(2)]) });
  const jobs = await mynexthire.fetch(
    { name: 'Acme', provider: 'mynexthire', careers_url: 'https://careers.example.com', mynexthire: { tenant: 'acme' } },
    ctx,
  );
  assert.equal(jobs.length, 2);
  assert.ok(jobs[0].url.startsWith('https://careers.example.com/#/careers?src%3Dcareers%26p%3D'));
  assert.equal(jobs[0].company, 'Acme');
  assert.deepEqual(ctx.calls.map(c => c.url).sort(), [
    'https://acme.mynexthire.com/employer/careers/reqlist/get',
    'https://acme.mynexthire.com/employer/jobboard/details_by_shortname/get/acme/',
  ]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');
  const post = ctx.calls.find(c => c.url.endsWith('/reqlist/get'));
  assert.equal(post.opts.method, 'POST');
  assert.deepEqual(JSON.parse(post.opts.body), { source: 'careers', code: '', filterByBuId: -1 });
});

test('fetch: tenant is read from a mynexthire.com careers_url', async () => {
  const ctx = mockCtx({ config: {}, list: list([row(1)]) });
  const jobs = await mynexthire.fetch({ name: 'ExampleCo', careers_url: 'https://exampleco.mynexthire.com/employer/jobs' }, ctx);
  assert.ok(jobs[0].url.startsWith('https://exampleco.mynexthire.com/employer/jobs?src%3D'));
});

test('fetch: an unusable tenant throws before any request', async () => {
  for (const entry of [
    { name: 'Acme', careers_url: 'https://careers.example.com' },
    { name: 'Acme', mynexthire: { tenant: 'evil.example/x' } },
    { name: 'Acme', mynexthire: { tenant: 'a/../b' } },
  ]) {
    const ctx = mockCtx({ config: {}, list: list([]) });
    await assert.rejects(mynexthire.fetch(entry, ctx), /mynexthire\.tenant/);
    assert.equal(ctx.calls.length, 0);
  }
});

test('probe: exactly one list request and rejections propagate unwrapped', async () => {
  const ctx = mockCtx({ config: {}, list: list([row(1)]) }, { maxPages: 1 });
  await mynexthire.fetch({ name: 'Acme', mynexthire: { tenant: 'acme' } }, ctx);
  assert.equal(ctx.calls.filter(c => c.url.endsWith('/reqlist/get')).length, 1);

  class ProbePageBudgetReached extends Error {}
  const boom = new ProbePageBudgetReached('budget');
  boom.status = 400; // non-retryable, so the helper rethrows it as-is
  await assert.rejects(
    mynexthire.fetch({ name: 'Acme', mynexthire: { tenant: 'acme' } }, mockCtx({ config: {}, list: boom }, { maxPages: 1 })),
    e => e === boom,
  );
});

test('a failed config read fails the pull rather than guessing the job URL base', async () => {
  const err = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(
    mynexthire.fetch({ name: 'Acme', mynexthire: { tenant: 'acme' } }, mockCtx({ config: err, list: list([row(1)]) })),
    e => e === err,
  );
});
