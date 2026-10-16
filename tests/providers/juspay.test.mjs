import test from 'node:test';
import assert from 'node:assert/strict';
import juspay, { parseJuspayResponse } from '../../sources/providers/juspay.mjs';

const row = (id, over = {}) => ({
  category: 'Engineering',
  experience_year: 2,
  is_global: true,
  job_description_career: '# **About ExampleCo**\n\nBuild <b>widgets</b> &amp; gadgets.',
  job_description_template: '',
  job_id: id,
  job_location: 'Springfield',
  job_title: `Engineer ${id}`,
  job_type: 'Full-Time',
  opening_status: true,
  ...over,
});
const body = rows => ({ allJobs: rows, summary: { count: rows.length, totalCount: 1000 } });

function mockCtx(reply) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

test('id and explicit-only detect', () => {
  assert.equal(juspay.id, 'juspay');
  assert.ok(juspay.detect({ provider: 'juspay' })?.url);
  assert.equal(juspay.detect({ careers_url: 'https://juspay.io/careers' }), null);
  assert.equal(juspay.detect(null), null);
});

test('normalizes a row: careers-page URL from job_id, description as plain text, no extra fields', () => {
  assert.deepEqual(parseJuspayResponse(body([row('ACME-01')]), 'Acme'), [{
    title: 'Engineer ACME-01',
    url: 'https://juspay.io/careers/ACME-01',
    company: 'Acme',
    location: 'Springfield',
    description: '# **About ExampleCo** Build widgets & gadgets.',
  }]);
});

test('keeps only rows the public page presents: open and global', () => {
  const jobs = parseJuspayResponse(body([
    row('A1'),
    row('A2', { opening_status: false }),
    row('A3', { is_global: false }),
    row('A4', { is_global: null }),
    row('A5', { opening_status: 'true' }),
  ]), 'Acme');
  assert.deepEqual(jobs.map(j => j.url), ['https://juspay.io/careers/A1']);
});

test('drops rows without a title or usable id, and duplicate ids; empty description is omitted', () => {
  const jobs = parseJuspayResponse(body([
    row('B1', { job_title: '  ' }),
    row('', {}),
    row('\uD800'),
    row('B2', { job_description_career: null, job_location: null }),
    row('B2'),
  ]), 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://juspay.io/careers/B2');
  assert.equal(jobs[0].location, '');
  assert.equal('description' in jobs[0], false);
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseJuspayResponse(null, 'Acme'), []);
  assert.deepEqual(parseJuspayResponse({ allJobs: null }, 'Acme'), []);
  assert.deepEqual(parseJuspayResponse(body([]), 'Acme'), []);
  assert.throws(() => parseJuspayResponse({ somethingElse: 1 }, 'Acme'), /somethingElse/);
});

test('fetch makes one request, with isGlobal=true and redirect:error', async () => {
  const ctx = mockCtx(body([row('C1'), row('C2')]));
  const jobs = await juspay.fetch({ name: 'Acme', provider: 'juspay' }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  const url = new URL(ctx.calls[0].url);
  assert.equal(url.host, 'joinus.juspay.in');
  assert.equal(url.searchParams.get('isGlobal'), 'true');
});

test('a fetch failure propagates unwrapped', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(juspay.fetch({ name: 'Acme' }, mockCtx(boom)), e => e === boom);
});
