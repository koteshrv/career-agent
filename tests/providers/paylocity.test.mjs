import test from 'node:test';
import assert from 'node:assert/strict';
import paylocity, { parsePageData, parsePaylocityJobs, resolveBoardUrl } from '../../sources/providers/paylocity.mjs';

const GUID = '0f0f0f0f-1111-2222-3333-444444444444';
const BOARD = `https://recruiting.paylocity.com/recruiting/jobs/All/${GUID}/Acme-Co`;
const ORIGIN = 'https://recruiting.paylocity.com';
const row = (id, over = {}) => ({
  JobId: id, JobTitle: `Analyst ${id}`, Description: 'Count &amp; report', PublishedDate: '2026-10-08T11:10:50-05:00',
  LocationName: 'HQ', ShouldDisplayLocation: true,
  JobLocation: { City: 'Denver', State: 'CO', Country: 'USA' }, ...over,
});
const page = (jobs) => `<html><script>\nwindow.pageData = ${JSON.stringify({ ModuleTitle: 'Acme', Jobs: jobs })};\n</script></html>`;
function mockCtx({ html = page([row(1)]) } = {}) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); if (html instanceof Error) throw html; return html; } };
}
const entry = { name: 'Acme', careers_url: BOARD };

test('id, detect and host/path allowlist', () => {
  assert.equal(paylocity.id, 'paylocity');
  assert.equal(paylocity.detect(entry).url, BOARD);
  // sharded tenant hosts stay on their own host
  assert.equal(resolveBoardUrl({ careers_url: `https://2000recruiting.paylocity.com/recruiting/jobs/All/${GUID}` }), `https://2000recruiting.paylocity.com/recruiting/jobs/All/${GUID}`);
  for (const bad of [null, {}, { careers_url: `http://recruiting.paylocity.com/recruiting/jobs/All/${GUID}/x` }, { careers_url: `https://evil.example/recruiting/jobs/All/${GUID}/x` }, { careers_url: `https://recruiting.paylocity.com.evil.example/recruiting/jobs/All/${GUID}/x` }, { careers_url: 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/123' }, { careers_url: `https://recruiting.paylocity.com/recruiting/jobs/All/not-a-guid/x` }, { careers_url: 'nope' }, { careers_url: 7 }]) {
    assert.equal(paylocity.detect(bad), null);
  }
});

test('pageData is read from the board HTML', () => {
  assert.equal(parsePageData(page([])).Jobs.length, 0);
  assert.equal(parsePageData('<html>nothing</html>'), null);
  assert.equal(parsePageData('window.pageData = {broken'), null);
  assert.equal(parsePageData(null), null);
});

test('normalizes rows; drops broken and duplicate ones; entities decoded', () => {
  const data = { Jobs: [row(5), row(5), row(6, { JobTitle: '' }), row('\uD800'), null, row(7, { JobLocation: null, LocationName: 'Branch', PublishedDate: 'bad', Description: null })] };
  const jobs = parsePaylocityJobs(data, 'Acme', ORIGIN);
  assert.deepEqual(jobs[0], {
    title: 'Analyst 5', url: `${ORIGIN}/Recruiting/Jobs/Details/5`, company: 'Acme',
    location: 'Denver, CO, USA', postedAt: Date.parse('2026-10-08T11:10:50-05:00'), description: 'Count & report',
  });
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].location, 'Branch');
  assert.equal(jobs[1].postedAt, undefined);
  assert.equal(jobs[1].description, undefined);
});

test('empty or absent Jobs is an empty board; a wrong-typed Jobs throws', () => {
  assert.deepEqual(parsePaylocityJobs(null, 'Acme', ORIGIN), []);
  assert.deepEqual(parsePaylocityJobs({ ModuleTitle: 'Acme' }, 'Acme', ORIGIN), []);
  assert.deepEqual(parsePaylocityJobs({ Jobs: [] }, 'Acme', ORIGIN), []);
  assert.throws(() => parsePaylocityJobs({ Jobs: 'nope' }, 'Acme', ORIGIN), /Jobs/);
});

test('fetch: one request with redirect:error; guard and layout failures are loud', async () => {
  const ctx = mockCtx();
  assert.equal((await paylocity.fetch(entry, ctx)).length, 1);
  assert.deepEqual(ctx.calls.map((c) => c.url), [BOARD]);
  for (const c of ctx.calls) assert.equal(c.opts.redirect, 'error');

  const bad = mockCtx();
  await assert.rejects(paylocity.fetch({ name: 'Acme', careers_url: 'https://evil.example/' }, bad), /cannot derive/);
  assert.equal(bad.calls.length, 0);
  await assert.rejects(paylocity.fetch(entry, mockCtx({ html: '<html>no data</html>' })), /pageData/);
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(paylocity.fetch(entry, mockCtx({ html: boom })), (e) => e === boom);
});
