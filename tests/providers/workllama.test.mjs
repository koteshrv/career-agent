import test from 'node:test';
import assert from 'node:assert/strict';
import workllama, { parseWorkLlamaPage, resolveOrigin, resolveCode } from '../../sources/providers/workllama.mjs';

const ORIGIN = 'https://acme.workllama.com';
const BASE = `${ORIGIN}/atsuser/jobdetails/`;
const row = (id, over = {}) => ({
  jobPostingId: id, jobPostingName: `Engineer ${id} `, jobPublishDTTM: 1790961965000,
  facility: { city: 'Springfield', state: 'IL', country: 'US' }, jobPostingDescription: '<p>Build <b>things</b> &amp; ship.</p>', ...over,
});
const page = (start, n, total) => ({ resultCount: total, publishedJobs: Array.from({ length: n }, (_, i) => row(start + i)) });
const entry = { name: 'Acme', careers_url: `${ORIGIN}/atsuser/`, workllama: { code: 'ACME' } };
function mockCtx(reply, extra = {}) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchJson: async (url, opts) => {
    const pageNumber = JSON.parse(opts.body).pageNumber;
    calls.push({ url, opts, pageNumber });
    const r = reply(pageNumber);
    if (r instanceof Error) throw r;
    return r;
  }, ...extra };
}

test('id, detect and tenant allowlist', () => {
  assert.equal(workllama.id, 'workllama');
  assert.equal(workllama.detect(entry).url, `${ORIGIN}/atsuser/`);
  assert.equal(resolveOrigin({ careers_url: 'https://ACME.workllama.com/x' }), ORIGIN);
  for (const bad of [null, {}, { careers_url: 'http://acme.workllama.com' }, { careers_url: 'https://acme.workllama.com.evil.example/' }, { careers_url: 'https://www.workllama.com/' }, { careers_url: 'https://acme.workllama.com:444/' }, { careers_url: 'https://careers.acme.example/' }, { careers_url: 5 }]) {
    assert.equal(resolveOrigin(bad), null);
    assert.equal(workllama.detect(bad), null);
  }
  assert.equal(workllama.detect({ careers_url: ORIGIN }), null); // no code
  assert.equal(resolveCode({ workllama: { code: 'a/b' } }), null);
});

test('normalizes a row: title trim, location, epoch date, description text', () => {
  const { jobs, total } = parseWorkLlamaPage({ resultCount: 3, publishedJobs: [row(7), row(8, { jobPostingName: ' ' }), row(null), row('\uD800'), row(9, { facility: null, jobPublishDTTM: 'bad', jobPostingDescription: null })] }, 'Acme', BASE);
  assert.equal(total, 3);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], { title: 'Engineer 7', url: `${BASE}7`, company: 'Acme', location: 'Springfield, IL, US', postedAt: 1790961965000, description: 'Build things & ship.' });
  assert.equal(jobs[1].location, '');
  assert.equal(jobs[1].postedAt, undefined);
  assert.equal(jobs[1].description, undefined);
});

test('empty body or empty board is []; an undocumented shape throws', () => {
  assert.deepEqual(parseWorkLlamaPage(null, 'Acme', BASE).jobs, []);
  assert.deepEqual(parseWorkLlamaPage({ resultCount: 0, publishedJobs: [] }, 'Acme', BASE).jobs, []);
  assert.throws(() => parseWorkLlamaPage({ errorCode: 'x' }, 'Acme', BASE), /errorCode/);
});

test('fetch pages to resultCount with POST + redirect:error to the code endpoint', async () => {
  const ctx = mockCtx((p) => page((p - 1) * 50, Math.max(0, Math.min(50, 120 - (p - 1) * 50)), 120));
  const jobs = await workllama.fetch(entry, ctx);
  assert.equal(jobs.length, 120);
  assert.equal(ctx.calls.length, 3);
  for (const c of ctx.calls) {
    assert.equal(c.url, `${ORIGIN}/wl-jobs-svc/api/v2/jobpostings/ACME`);
    assert.equal(c.opts.method, 'POST');
    assert.equal(c.opts.redirect, 'error');
  }
});

test('job_base builds branded links; an http base is ignored', async () => {
  const ctx = mockCtx(() => page(1, 1, 1));
  const [job] = await workllama.fetch({ ...entry, workllama: { code: 'ACME', job_base: 'https://jobs.acme.example/search' } }, ctx);
  assert.equal(job.url, 'https://jobs.acme.example/job/1');
  const [plain] = await workllama.fetch({ ...entry, workllama: { code: 'ACME', job_base: 'http://jobs.acme.example' } }, mockCtx(() => page(1, 1, 1)));
  assert.equal(plain.url, `${BASE}1`);
});

test('own page ceiling stops the walk even when the source reports more', async () => {
  const ctx = mockCtx((p) => page(p * 50, 50, 1_000_000));
  await workllama.fetch({ ...entry, max_pages: 4 }, ctx);
  assert.equal(ctx.calls.length, 4);
});

test('probe makes one request and rejections propagate; a later failure keeps earlier pages', async () => {
  const probe = mockCtx((p) => page(p * 50, 50, 5000), { maxPages: 1 });
  await workllama.fetch(entry, probe);
  assert.equal(probe.calls.length, 1);
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(workllama.fetch(entry, mockCtx(() => boom, { maxPages: 1 })), (e) => e === boom);
  const jobs = await workllama.fetch(entry, mockCtx((p) => (p === 3 ? boom : page(p * 50, 50, 5000))));
  assert.equal(jobs.length, 100);
});

test('refuses a non-WorkLlama host or a missing code before any request', async () => {
  const ctx = mockCtx(() => page(0, 1, 1));
  await assert.rejects(workllama.fetch({ name: 'Acme', careers_url: 'https://evil.example/', workllama: { code: 'ACME' } }, ctx), /cannot derive/);
  await assert.rejects(workllama.fetch({ name: 'Acme', careers_url: ORIGIN }, ctx), /workllama\.code/);
  assert.equal(ctx.calls.length, 0);
});
