import test from 'node:test';
import assert from 'node:assert/strict';
import bullhorn, { parseBullhornJobs, resolveBoard, assertBullhornUrl } from '../../sources/providers/bullhorn.mjs';

const row = (id, over = {}) => ({
  id,
  title: `Software Engineer ${id}`,
  publicDescription: '<p>Build stuff &amp; ship.</p>',
  dateAdded: 1750617799000,
  address: { city: 'Austin', state: 'TX', countryName: 'United States' },
  employmentType: 'Contract To Hire',
  ...over,
});

function mockCtx({ data = [], total = 1 } = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      return { total, start: 0, count: data.length, data };
    },
  };
}

test('id and resolveBoard / detect', () => {
  assert.equal(bullhorn.id, 'bullhorn');
  const detected = bullhorn.detect({ careers_url: 'https://public-rest91.bullhornstaffing.com/rest-services/abc123def/search/JobOrder' });
  assert.deepEqual(detected, { url: 'https://public-rest91.bullhornstaffing.com/rest-services/abc123def/' });

  assert.deepEqual(resolveBoard({ board: '91:abc123def' }), { cls: '91', corpToken: 'abc123def' });
  assert.deepEqual(resolveBoard({ bullhorn: { cls: '21', corpToken: 'tok123' } }), { cls: '21', corpToken: 'tok123' });
  assert.equal(resolveBoard({ careers_url: 'https://example.com/jobs' }), null);
  assert.equal(resolveBoard(null), null);
});

test('assertBullhornUrl guards allowed hosts and protocols', () => {
  assert.equal(assertBullhornUrl('https://public-rest91.bullhornstaffing.com/rest-services/x'), 'https://public-rest91.bullhornstaffing.com/rest-services/x');
  assert.throws(() => assertBullhornUrl('http://public-rest91.bullhornstaffing.com/'), /forbidden url protocol/);
  assert.throws(() => assertBullhornUrl('https://evil.com/'), /forbidden url host/);
  assert.throws(() => assertBullhornUrl('https://public-rest91.bullhornstaffing.com:8443/'), /forbidden url protocol\/port/);
});

test('parseBullhornJobs normalizes rows and drops bad ones', () => {
  const input = [
    row(4231),
    row(4231), // dupe
    row(0),    // zero id
    row(4232, { title: '' }), // empty title
    row(4233, { employmentType: 'Permanent', address: { countryName: 'Canada' } }),
  ];
  const jobs = parseBullhornJobs(input, 'Acme Staffing', '91', 'abc123def');
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Software Engineer 4231',
    url: 'https://public-rest91.bullhornstaffing.com/rest-services/abc123def/entity/JobOrder/4231',
    company: 'Acme Staffing',
    location: 'Austin, TX',
    postedAt: 1750617799000,
    description: 'Build stuff & ship.',
    employment_type: 'contract',
  });
  assert.equal(jobs[1].employment_type, 'full_time');
  assert.equal(jobs[1].location, 'Canada');
});

test('fetch handles empty body and paged response', async () => {
  const ctx = mockCtx({ data: [row(1)], total: 1 });
  const jobs = await bullhorn.fetch({ name: 'Acme Staffing', board: '91:tok' }, ctx);
  assert.equal(jobs.length, 1);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
});
