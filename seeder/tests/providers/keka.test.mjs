import test from 'node:test';
import assert from 'node:assert/strict';
import keka, { parseKekaJobs, parseOrgId, resolveOrigin } from '../../sources/providers/keka.mjs';

const GUID = '0f0f0f0f-1111-2222-3333-444444444444';
const PAGE = `<html><img src="/ats/documents/${GUID}/careerportal/logo.png"></html>`;
const row = (id, over = {}) => ({
  id, title: `Analyst ${id}`, description: '<div>Do &amp; learn</div>', publishedOn: '2026-01-02T03:04:05.000Z',
  jobLocations: [{ name: 'Pune', city: 'Pune', state: 'MH', countryName: 'India' }], ...over,
});
function mockCtx({ html = PAGE, jobs = [] } = {}) {
  const calls = [];
  const reply = (v) => { if (v instanceof Error) throw v; return v; };
  return { calls, sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); return reply(html); }, fetchJson: async (url, opts) => { calls.push({ url, opts }); return reply(jobs); } };
}
const entry = { name: 'Acme', careers_url: 'https://acme.keka.com/careers/' };

test('id, detect and tenant allowlist', () => {
  assert.equal(keka.id, 'keka');
  assert.equal(keka.detect(entry).url, 'https://acme.keka.com/careers/');
  assert.equal(resolveOrigin({ careers_url: 'https://Acme.keka.com/careers' }), 'https://acme.keka.com');
  for (const bad of [null, {}, { careers_url: 'http://acme.keka.com/careers/' }, { careers_url: 'https://acme.keka.com.evil.example/' }, { careers_url: 'https://www.keka.com/careers' }, { careers_url: 'https://acme.keka.com:8443/' }, { careers_url: 'nope' }, { careers_url: 7 }]) {
    assert.equal(keka.detect(bad), null);
  }
});

test('org id is read from the careers page', () => {
  assert.equal(parseOrgId(PAGE), GUID);
  assert.equal(parseOrgId('<html>nothing</html>'), null);
  assert.equal(parseOrgId(null), null);
});

test('normalizes rows; drops broken and duplicate ones', () => {
  const jobs = parseKekaJobs([row(5), row(5), row(6, { title: '' }), row('\uD800'), null, row(7, { jobLocations: [], publishedOn: 'bad' })], 'Acme', 'https://acme.keka.com');
  assert.deepEqual(jobs[0], {
    title: 'Analyst 5', url: 'https://acme.keka.com/careers/jobdetails/5', company: 'Acme',
    location: 'Pune, MH, India', postedAt: Date.parse('2026-01-02T03:04:05.000Z'), description: 'Do & learn',
  });
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].location, '');
  assert.equal(jobs[1].postedAt, undefined);
});

test('empty body is an empty board; a non-array shape throws', () => {
  assert.deepEqual(parseKekaJobs(null, 'Acme', 'https://acme.keka.com'), []);
  assert.deepEqual(parseKekaJobs([], 'Acme', 'https://acme.keka.com'), []);
  assert.throws(() => parseKekaJobs({ message: 'x' }, 'Acme', 'https://acme.keka.com'), /message/);
});

test('fetch: page then feed, both with redirect:error; keka.orgId skips the page', async () => {
  const ctx = mockCtx({ jobs: [row(1)] });
  assert.equal((await keka.fetch(entry, ctx)).length, 1);
  assert.deepEqual(ctx.calls.map((c) => c.url), ['https://acme.keka.com/careers/', `https://acme.keka.com/careers/api/embedjobs/default/active/${GUID}`]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');

  const direct = mockCtx({ jobs: [row(1)] });
  await keka.fetch({ ...entry, keka: { orgId: GUID } }, direct);
  assert.equal(direct.calls.length, 1);
});

test('fails loud on an unusable tenant or org id; a page without an org id uses the tenant feed', async () => {
  const bad = mockCtx();
  await assert.rejects(keka.fetch({ name: 'Acme', careers_url: 'https://evil.example/careers/' }, bad), /cannot derive/);
  assert.equal(bad.calls.length, 0);
  await assert.rejects(keka.fetch({ ...entry, keka: { orgId: '../x' } }, bad), /not a GUID/);
  assert.equal(bad.calls.length, 0);
  const noOrg = mockCtx({ html: '<html></html>', jobs: [row(1)] });
  assert.equal((await keka.fetch(entry, noOrg)).length, 1);
  assert.equal(noOrg.calls[1].url, 'https://acme.keka.com/careers/api/jobs/default/active');
  assert.equal(noOrg.calls[1].opts.redirect, 'error');
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(keka.fetch(entry, mockCtx({ jobs: boom })), (e) => e === boom);
});
