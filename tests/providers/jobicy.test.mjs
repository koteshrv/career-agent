import test from 'node:test';
import assert from 'node:assert/strict';
import jobicy, { parseJobicyResponse } from '../../sources/providers/jobicy.mjs';

const row = (n, over = {}) => ({
  jobTitle: `Frontend Engineer ${n}`,
  url: `https://jobicy.com/jobs/frontend-engineer-${n}`,
  companyName: 'Acme',
  jobGeo: 'Europe',
  pubDate: '2026-10-01 09:00:00',
  ...over,
});

test('id and detect', () => {
  assert.equal(jobicy.id, 'jobicy');
  assert.equal(jobicy.detect({ provider: 'jobicy' }).url, 'https://jobicy.com/api/v2/remote-jobs?count=50');
  assert.equal(jobicy.detect({ provider: 'lever' }), null);
  assert.equal(jobicy.detect(null), null);
});

test('parseJobicyResponse maps fields, host-locks url, keeps per-job company', () => {
  const jobs = parseJobicyResponse({ jobs: [row(1), row(2, { companyName: 'Globex' })] }, 'Jobicy Board');
  assert.deepEqual(jobs[0], {
    title: 'Frontend Engineer 1',
    url: 'https://jobicy.com/jobs/frontend-engineer-1',
    company: 'Acme',
    location: 'Europe',
    postedAt: Date.parse('2026-10-01 09:00:00'),
  });
  assert.equal(jobs[1].company, 'Globex');
});

test('drops broken rows and falls back to the default company', () => {
  const jobs = parseJobicyResponse({ jobs: [
    row(1, { companyName: '', pubDate: 'garbage', jobGeo: 7 }),
    row(2, { jobTitle: ' ' }),
    row(3, { url: 'https://evil.example/x' }),
    row(4, { url: 'http://jobicy.com/x' }),
    null,
  ] }, 'Jobicy Board');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].company, 'Jobicy Board');
  assert.equal(jobs[0].location, '');
  assert.equal(jobs[0].postedAt, undefined);
});

test('fetch uses redirect:error; bad shape throws', async () => {
  const calls = [];
  const ctx = { fetchJson: async (url, opts) => { calls.push({ url, opts }); return { jobs: [row(1)] }; } };
  const jobs = await jobicy.fetch({ name: 'Jobicy Board' }, ctx);
  assert.equal(jobs.length, 1);
  assert.deepEqual(calls, [{ url: 'https://jobicy.com/api/v2/remote-jobs?count=50', opts: { redirect: 'error' } }]);
  await assert.rejects(jobicy.fetch({}, { fetchJson: async () => ({ nope: true }) }), /unexpected API response/);
});

test('inline JD html is stripped into description, excerpt as fallback', () => {
  const [a, b, c] = parseJobicyResponse({ jobs: [
    row(1, { jobDescription: '<p>React &amp; <b>TS</b></p>', jobExcerpt: '<p>short</p>' }),
    row(2, { jobExcerpt: '<p>short</p>' }),
    row(3),
  ] });
  assert.equal(a.description, 'React & TS');
  assert.equal(b.description, 'short');
  assert.equal('description' in c, false);
});
