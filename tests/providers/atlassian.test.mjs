import test from 'node:test';
import assert from 'node:assert/strict';
import atlassian, { parseAtlassianResponse } from '../../sources/providers/atlassian.mjs';

const item = (id, over = {}) => ({
  portalJobPost: { portalId: 17, portalUrl: `https://careers.example.com/jobs/${id}/engineer/job`, id, updatedDate: '2026-01-02 03:33 PM' },
  id,
  title: `Engineer ${id}`,
  type: 'Full-Time',
  locations: ['Springfield - United States -   Springfield,  62701 United States', 'Remote - Remote'],
  category: 'Engineering',
  overview: '<p><strong>Working at ExampleCo</strong></p>',
  responsibilities: '<ul><li><p>Build things &amp; ship them</p></li></ul>',
  qualifications: '<ul><li><p>5+ years</p></li></ul>',
  applyUrl: `https://careers.example.com/jobs/${id}/engineer/job?mode=apply`,
  ...over,
});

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
  assert.equal(atlassian.id, 'atlassian');
  assert.ok(atlassian.detect({ provider: 'atlassian' })?.url);
  assert.equal(atlassian.detect({ careers_url: 'https://www.atlassian.com/company/careers/all-jobs' }), null);
  assert.equal(atlassian.detect(null), null);
});

test('normalizes a row: details URL from id, tidy locations, description from the three HTML parts', () => {
  assert.deepEqual(parseAtlassianResponse([item(101)], 'Acme'), [{
    title: 'Engineer 101',
    url: 'https://www.atlassian.com/company/careers/details/101',
    company: 'Acme',
    location: 'Springfield - United States - Springfield, 62701 United States; Remote - Remote',
    description: 'Working at ExampleCo Build things & ship them 5+ years',
  }]);
});

test('drops rows without a title or id and duplicate ids; tolerates missing optional fields', () => {
  const jobs = parseAtlassianResponse([
    item(1, { title: '  ' }),
    item(2, { id: null }),
    item('\uD800'),
    null,
    item(3, { locations: null, overview: null, responsibilities: undefined, qualifications: 7 }),
    item(3),
  ], 'Acme');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://www.atlassian.com/company/careers/details/3');
  assert.equal(jobs[0].location, '');
  assert.ok(!('description' in jobs[0]));
});

test('empty body is an empty board; an undocumented shape throws', () => {
  assert.deepEqual(parseAtlassianResponse(null, 'Acme'), []);
  assert.deepEqual(parseAtlassianResponse([], 'Acme'), []);
  assert.throws(() => parseAtlassianResponse({ somethingElse: 1 }, 'Acme'), /somethingElse/);
});

test('fetch makes one request with redirect:error and uses entry.name as company', async () => {
  const ctx = mockCtx([item(1), item(2)]);
  const jobs = await atlassian.fetch({ name: 'Acme', provider: 'atlassian' }, ctx);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, 'https://www.atlassian.com/endpoint/careers/listings');
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});

test('a fetch rejection propagates unwrapped', async () => {
  const boom = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(atlassian.fetch({ name: 'Acme' }, mockCtx(boom)), e => e === boom);
});
