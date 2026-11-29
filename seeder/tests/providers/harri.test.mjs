import test from 'node:test';
import assert from 'node:assert/strict';
import harri, {
  resolveHarriSlug,
  assertHarriUrl,
  parseHarriJob,
} from '../../sources/providers/harri.mjs';

test('id and resolveHarriSlug / detect', () => {
  assert.equal(harri.id, 'harri');
  const d = harri.detect({ careers_url: 'https://harri.com/wendysukcareers' });
  assert.deepEqual(d, { url: 'https://harri.com/wendysukcareers' });

  assert.equal(resolveHarriSlug({ board: 'brindisakitchenscareers' }), 'brindisakitchenscareers');
  assert.equal(resolveHarriSlug({ harri: { slug: 'jollibeegroupna' } }), 'jollibeegroupna');
  assert.equal(resolveHarriSlug({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertHarriUrl guards allowed hosts', () => {
  assert.equal(assertHarriUrl('https://gateway.harri.com/core/api/v1/profile/slug/x'), 'https://gateway.harri.com/core/api/v1/profile/slug/x');
  assert.equal(assertHarriUrl('https://harri.com/x/job/123-cook'), 'https://harri.com/x/job/123-cook');
  assert.throws(() => assertHarriUrl('http://gateway.harri.com/'), /forbidden url protocol/);
  assert.throws(() => assertHarriUrl('https://evil.com/'), /forbidden url host/);
});

test('parseHarriJob formats listed job rows', () => {
  const row = {
    id: 2858700,
    brand: { slug: 'WendysMerantunWay' },
    position: { name: 'Crew Member' },
    locations: [{ city: 'London', state: null, country: 'United Kingdom' }],
    publishTime: '2026-10-20T08:55:58Z',
  };

  const job = parseHarriJob(row, 'wendysukcareers', "Wendy's UK");
  assert.notEqual(job, null);
  assert.deepEqual(job, {
    title: 'Crew Member',
    url: 'https://harri.com/WendysMerantunWay/job/2858700-crew-member',
    company: "Wendy's UK",
    location: 'London, United Kingdom',
    postedAt: Date.parse('2026-10-20T08:55:58Z'),
  });
});

test('parseHarriJob handles empty title and missing locations', () => {
  assert.equal(parseHarriJob(null, 's', 'c'), null);
  assert.equal(parseHarriJob({ id: 1, position: { name: '' } }, 's', 'c'), null);

  const job = parseHarriJob({ id: 99, aliasPosition: 'Store Manager' }, 'slug1', 'Acme');
  assert.equal(job.title, 'Store Manager');
  assert.equal(job.location, '');
  assert.equal(job.url, 'https://harri.com/slug1/job/99-store-manager');
});
