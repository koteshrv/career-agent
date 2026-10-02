import test from 'node:test';
import assert from 'node:assert/strict';
import recruiterflow, { parseRecruiterflowPage, resolveTenant } from '../../sources/providers/recruiterflow.mjs';

const job = (id, name, details, extra = {}) => ({ apply_link: `acme/jobs/${id}`, details, employment_type: 'Full time', job_id: id, job_name: name, last_opened: '2026-04-08T07:05:07+0000', remote_type: null, ...extra });
const list = {
  department: [['Engineering', [job(1, 'Staff Engineer', 'Pune'), job(2, 'Designer', 'Remote')]], ['Ops', [job(3, 'Analyst', 'Pune', { last_opened: 'garbage' })]]],
  group: [['Engineering', [job(1, 'Staff Engineer', 'Pune'), job(2, 'Designer', 'Remote')]], ['Ops', [job(3, 'Analyst', 'Pune')]]],
  location: [['Pune', [job(1, 'Staff Engineer', 'Engineering'), job(3, 'Analyst', 'Ops')]], ['Remote', [job(2, 'Designer', 'Engineering')]]],
};
const page = (obj) => `<html><script>\n  window.jobsList = ${JSON.stringify(obj)};\n  other();</script></html>`;
const entry = { name: 'Acme', provider: 'recruiterflow', careers_url: 'https://recruiterflow.com/acme/jobs' };

test('id, detect and tenant resolution', () => {
  assert.equal(recruiterflow.id, 'recruiterflow');
  assert.equal(recruiterflow.detect(entry).url, 'https://recruiterflow.com/acme/jobs');
  assert.equal(resolveTenant({ provider: 'recruiterflow', recruiterflow: { tenant: 'exampleco' } }), 'exampleco');
  for (const bad of [null, {}, { careers_url: 'http://recruiterflow.com/acme/jobs' }, { careers_url: 'https://evil.example/acme/jobs' }, { careers_url: 'https://recruiterflow.com/' }, { careers_url: 'nope' }, { careers_url: 42 }]) {
    assert.equal(recruiterflow.detect(bad), null);
  }
});

test('dedupes by job_id across groupings; location from the location grouping; NaN-safe date', () => {
  const jobs = parseRecruiterflowPage(page(list), 'Acme', 'acme');
  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs[0], { title: 'Staff Engineer', url: 'https://recruiterflow.com/acme/jobs/1', company: 'Acme', location: 'Pune', postedAt: Date.parse('2026-04-08T07:05:07Z') });
  assert.equal(jobs[1].location, 'Remote');
  assert.equal(jobs[2].postedAt, undefined);
});

test('drops broken rows; empty lists are an empty board; a missing or corrupt payload throws', () => {
  assert.deepEqual(parseRecruiterflowPage(page({ department: [['X', [job(1, ' ', 'Pune'), job('\uD800', 'Bad', 'Pune'), null]]], group: [], location: [] }), 'Acme', 'acme'), []);
  assert.deepEqual(parseRecruiterflowPage(page({ department: [], group: [], location: [] }), 'Acme', 'acme'), []);
  assert.throws(() => parseRecruiterflowPage('<html></html>', 'Acme', 'acme'), /jobsList not found/);
  assert.throws(() => parseRecruiterflowPage('window.jobsList = {oops};\n', 'Acme', 'acme'), /not valid JSON/);
});

test('fetch makes one redirect:error request to the careers page', async () => {
  const calls = [];
  const ctx = { fetchText: async (url, opts) => { calls.push({ url, opts }); return page(list); } };
  assert.equal((await recruiterflow.fetch(entry, ctx)).length, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://recruiterflow.com/acme/jobs');
  assert.equal(calls[0].opts.redirect, 'error');
});

test('refuses to fetch without a resolvable tenant', async () => {
  const calls = [];
  const ctx = { fetchText: async (u) => { calls.push(u); return ''; } };
  await assert.rejects(recruiterflow.fetch({ name: 'Acme', careers_url: 'https://evil.example/x' }, ctx), /cannot derive/);
  assert.equal(calls.length, 0);
});
