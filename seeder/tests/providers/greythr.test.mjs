import test from 'node:test';
import assert from 'node:assert/strict';
import greythr, { parseGreythrJobs, resolveOrigin, mapEmploymentType } from '../../sources/providers/greythr.mjs';

const row = (id, over = {}) => ({
  id,
  title: `Software Engineer ${id}`,
  slug: `se-${id}`,
  description: '<p>Build &amp; scale systems.</p>',
  published_on_career_page: '2026-10-23T07:14:09.275Z',
  locations: ['519'],
  job_type: 'Full-time',
  is_remote: false,
  apply_url: `https://specsmakershrm.greythr.com/hire/jobs/se-${id}`,
  ...over,
});

function mockCtx({ jobs = { data: [] }, cats = { value: {} } } = {}) {
  const calls = [];
  const reply = (v) => { if (v instanceof Error) throw v; return v; };
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      if (url.includes('published_jobs')) return reply(jobs);
      if (url.includes('emp-category')) return reply(cats);
      return reply({});
    },
  };
}

const entry = { company: 'Specsmakers', careers_url: 'https://specsmakershrm.greythr.com/hire/jobs/' };

test('id, detect and tenant allowlist', () => {
  assert.equal(greythr.id, 'greythr');
  assert.equal(greythr.detect(entry).url, 'https://specsmakershrm.greythr.com/hire/jobs/');
  assert.equal(resolveOrigin({ careers_url: 'https://SpecsmakersHRM.greythr.com/hire/jobs/' }), 'https://specsmakershrm.greythr.com');
  assert.equal(resolveOrigin({ url: 'https://greytip.greythr.com/' }), 'https://greytip.greythr.com');

  for (const bad of [
    null,
    {},
    { careers_url: 'http://specsmakershrm.greythr.com/hire/jobs/' },
    { careers_url: 'https://specsmakershrm.greythr.com.evil.example/' },
    { careers_url: 'https://www.greythr.com/hire/jobs/' },
    { careers_url: 'https://community.greythr.com/hire/jobs/' },
    { careers_url: 'https://specsmakershrm.greythr.com:8443/' },
    { careers_url: 'not-a-url' },
    { careers_url: 123 },
  ]) {
    assert.equal(greythr.detect(bad), null);
  }
});

test('mapEmploymentType handles picklist values', () => {
  assert.equal(mapEmploymentType('Full-time'), 'full_time');
  assert.equal(mapEmploymentType('Full Time'), 'full_time');
  assert.equal(mapEmploymentType('Part-time'), 'part_time');
  assert.equal(mapEmploymentType('Internship'), 'internship');
  assert.equal(mapEmploymentType('Contract'), 'contract');
  assert.equal(mapEmploymentType('Direct Contract'), 'contract');
  assert.equal(mapEmploymentType('Unknown'), undefined);
  assert.equal(mapEmploymentType(null), undefined);
});

test('normalizes rows; maps location, workMode, date and description', () => {
  const categoryMap = { '519': 'Chennai' };
  const jobs = parseGreythrJobs(
    [
      row('1'),
      row('1'), // duplicate
      row('2', { title: '   ' }), // empty title
      row('\uD800'), // lone surrogate
      null, // null row
      row('3', { is_remote: true, locations: ['519', '999'], job_type: 'Internship' }),
      row('4', { apply_url: '', slug: '', locations: [] }),
    ],
    'Specsmakers',
    'https://specsmakershrm.greythr.com',
    categoryMap,
  );

  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs[0], {
    title: 'Software Engineer 1',
    url: 'https://specsmakershrm.greythr.com/hire/jobs/se-1',
    company: 'Specsmakers',
    location: 'Chennai',
    postedAt: Date.parse('2026-10-23T07:14:09.275Z'),
    employmentType: 'full_time',
    description: 'Build & scale systems.',
  });

  assert.equal(jobs[1].workMode, 'remote');
  assert.equal(jobs[1].employmentType, 'internship');
  assert.equal(jobs[1].location, 'Chennai');

  assert.equal(jobs[2].url, 'https://specsmakershrm.greythr.com/hire/jobs/4');
  assert.equal(jobs[2].location, '');
});

test('empty body is an empty board; non-array throws', () => {
  assert.deepEqual(parseGreythrJobs(null, 'Acme', 'https://acme.greythr.com'), []);
  assert.deepEqual(parseGreythrJobs([], 'Acme', 'https://acme.greythr.com'), []);
  assert.throws(() => parseGreythrJobs({ invalid: 'shape' }, 'Acme', 'https://acme.greythr.com'), /expected a JSON array/);
});

test('fetch: calls published_jobs and emp-category with redirect:error', async () => {
  const ctx = mockCtx({
    jobs: { data: [row('101')] },
    cats: { value: { '519': { name: 'Bengaluru' } } },
  });

  const jobs = await greythr.fetch(entry, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].location, 'Bengaluru');
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.calls[0].url, 'https://specsmakershrm.greythr.com/hire/api/career/published_jobs/');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(ctx.calls[0].opts.method, 'POST');
  assert.equal(ctx.calls[1].url, 'https://specsmakershrm.greythr.com/hire/api/greythr/emp-category/');
  assert.equal(ctx.calls[1].opts.redirect, 'error');
});

test('fetch: category fetch failure is non-fatal', async () => {
  const ctx = mockCtx({
    jobs: { data: [row('102')] },
    cats: new Error('Category API failed'),
  });

  const jobs = await greythr.fetch(entry, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Software Engineer 102');
  assert.equal(jobs[0].location, '');
});

test('fails loud on unusable tenant', async () => {
  const bad = mockCtx();
  await assert.rejects(
    greythr.fetch({ company: 'Acme', careers_url: 'https://evil.example.com/' }, bad),
    /cannot derive tenant/,
  );
  assert.equal(bad.calls.length, 0);
});
