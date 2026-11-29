import test from 'node:test';
import assert from 'node:assert/strict';
import justdial, { parseJustDialJobs } from '../../sources/providers/justdial.mjs';

const row = (id, over = {}) => ({
  Jobid: String(id),
  Jobtitle: `Field Sales Executive- Pune ${id}`,
  dept_name: 'Sales/Sales B2B',
  jobcity: 'Pune',
  jobdescription: '<p>Sell <b>Acme</b> &amp; services.</p>',
  contact_hr_loginid: 'acme.recruiter',
  ...over,
});

test('id and explicit-only detect', () => {
  assert.equal(justdial.id, 'justdial');
  assert.ok(justdial.detect({ provider: 'justdial' })?.url);
  assert.equal(justdial.detect({ careers_url: 'https://www.justdial.com/cms/career-opportunities/all-cities' }), null);
  assert.equal(justdial.detect(null), null);
});

test('normalizes a row: page-style URL slugs, location, text description, no HR id', () => {
  const [job] = parseJustDialJobs({ results: [row(621, { Jobtitle: 'Sr. Trainer – Learning (L&D)' })] }, 'Acme');
  assert.deepEqual(job, {
    title: 'Sr. Trainer – Learning (L&D)',
    url: 'https://www.justdial.com/cms/job-listing/Pune/Sales-Sales-B2B/Sr-Trainer-%E2%80%93-Learning-L%26D-/jobid-621?jobid=621&jdlite=0',
    company: 'Acme',
    location: 'Pune',
    description: 'Sell Acme & services.',
  });
  assert.ok(!JSON.stringify(job).includes('recruiter'));
});

test('multi-city rows use all-cities in the URL and a pipe-joined location', () => {
  const [job] = parseJustDialJobs({ results: [row(1, { jobcity: 'Pune, Mumbai' })] }, 'Acme');
  assert.match(job.url, /\/job-listing\/all-cities\/Sales-Sales-B2B\//);
  assert.equal(job.location, 'Pune | Mumbai');
});

test('missing city drops the city segment', () => {
  const [job] = parseJustDialJobs({ results: [row(1, { jobcity: '' })] }, 'Acme');
  assert.match(job.url, /\/job-listing\/Sales-Sales-B2B\/Field-Sales/);
  assert.equal(job.location, '');
});

test('scrubs emails and phone numbers out of descriptions', () => {
  const [job] = parseJustDialJobs({ results: [row(1, {
    jobdescription: '<p>Apply: jane.doe@example.com or call 98765 43210 / +91 9876543210 today.</p>',
  })] }, 'Acme');
  assert.equal(job.description, 'Apply: or call / today.');
});

test('drops bad rows and duplicates; empty description is omitted', () => {
  const jobs = parseJustDialJobs({ results: [
    row(1),
    row(1),
    row(2, { Jobtitle: ' ' }),
    row(''),
    row('\uD800'),
    null,
    row(3, { jobdescription: null }),
  ] }, 'Acme');
  assert.deepEqual(jobs.map(j => j.url.match(/jobid-(\d+)/)[1]), ['1', '3']);
  assert.equal('description' in jobs[1], false);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseJustDialJobs(null, 'Acme'), []);
  assert.deepEqual(parseJustDialJobs({ results: [], errors: [] }, 'Acme'), []);
  assert.deepEqual(parseJustDialJobs({ results: null }, 'Acme'), []);
  assert.throws(() => parseJustDialJobs({ jobs: [] }, 'Acme'), /jobs/);
});

test('fetch makes one POST with the careerList body and redirect:error', async () => {
  const calls = [];
  const ctx = { sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return { results: [row(1)] }; } };
  const jobs = await justdial.fetch({ name: 'Acme', provider: 'justdial' }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.body, 'action=careerList&city=&deptid=&asynce=false');
  assert.equal(calls[0].opts.redirect, 'error');
});
