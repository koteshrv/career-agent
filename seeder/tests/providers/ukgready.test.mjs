import test from 'node:test';
import assert from 'node:assert/strict';
import ukgready, { parseUKGReadyJobs, resolveUKGReadyBoard, assertUKGReadyUrl, formatLocation } from '../../sources/providers/ukgready.mjs';

const req = (id, over = {}) => ({
  id,
  job_title: `Engineer ${id}`,
  job_description: 'Build robust systems',
  is_remote_job: false,
  location: { city: 'Chicago', state: 'IL', country: 'USA' },
  ...over,
});

test('id and resolveUKGReadyBoard / detect', () => {
  assert.equal(ukgready.id, 'ukgready');
  const d = ukgready.detect({ careers_url: 'https://secure4.saashr.com/ta/6162397.careers' });
  assert.deepEqual(d, { url: 'https://secure4.saashr.com/ta/6162397.careers' });

  assert.deepEqual(resolveUKGReadyBoard({ board: 'secure4.saashr.com/6162397' }), { host: 'secure4.saashr.com', tenant: '6162397' });
  assert.deepEqual(resolveUKGReadyBoard({ careers_url: 'https://secure.workforceready.com.au/ta/1234.careers' }), { host: 'secure.workforceready.com.au', tenant: '1234' });
  assert.equal(resolveUKGReadyBoard({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertUKGReadyUrl guards allowed hosts', () => {
  assert.equal(assertUKGReadyUrl('https://secure4.saashr.com/ta/rest/ui'), 'https://secure4.saashr.com/ta/rest/ui');
  assert.equal(assertUKGReadyUrl('https://secure.workforceready.com.au/ta/rest/ui'), 'https://secure.workforceready.com.au/ta/rest/ui');
  assert.throws(() => assertUKGReadyUrl('http://secure4.saashr.com/'), /forbidden url protocol/);
  assert.throws(() => assertUKGReadyUrl('https://evil.com/'), /forbidden url host/);
});

test('formatLocation handles physical and remote', () => {
  assert.equal(formatLocation({ city: 'Phoenix', state: 'AZ', country: 'USA' }, false), 'Phoenix, AZ, USA');
  assert.equal(formatLocation(null, true), 'Remote');
  assert.equal(formatLocation(null, false), '');
});

test('parseUKGReadyJobs normalizes job rows', () => {
  const list = [
    req(101),
    req(101), // dupe
    req(102, { job_title: '' }), // missing title
    req(103, { is_remote_job: true, location: null }),
  ];
  const jobs = parseUKGReadyJobs(list, 'Acme', { host: 'secure4.saashr.com', tenant: '123' });
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    title: 'Engineer 101',
    url: 'https://secure4.saashr.com/ta/123.careers?ShowJob=101',
    company: 'Acme',
    location: 'Chicago, IL, USA',
    description: 'Build robust systems',
  });
  assert.equal(jobs[1].location, 'Remote');
});
