import test from 'node:test';
import assert from 'node:assert/strict';
import hirehive, {
  resolveHireHiveTenant,
  assertHireHiveUrl,
  parseHireHiveItem,
} from '../../sources/providers/hirehive.mjs';

test('id and resolveHireHiveTenant / detect', () => {
  assert.equal(hirehive.id, 'hirehive');
  const d = hirehive.detect({ careers_url: 'https://amcsgroup.hirehive.com' });
  assert.deepEqual(d, { url: 'https://amcsgroup.hirehive.com/api/v2/jobs' });

  assert.equal(resolveHireHiveTenant({ board: 'amcsgroup' }), 'amcsgroup');
  assert.equal(resolveHireHiveTenant({ hirehive: { tenant: 'redo' } }), 'redo');
  assert.equal(resolveHireHiveTenant({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertHireHiveUrl guards allowed hosts', () => {
  assert.equal(
    assertHireHiveUrl('https://amcsgroup.hirehive.com/api/v2/jobs?page=1&page_size=100'),
    'https://amcsgroup.hirehive.com/api/v2/jobs?page=1&page_size=100'
  );
  assert.throws(() => assertHireHiveUrl('http://amcsgroup.hirehive.com/'), /forbidden url protocol/);
  assert.throws(() => assertHireHiveUrl('https://evil.com/'), /forbidden url host/);
});

test('parseHireHiveItem maps payload correctly', () => {
  const item = {
    id: 'job_123',
    title: 'Senior Software Engineer',
    hosted_url: 'https://amcsgroup.hirehive.com/job/job_123',
    location: 'Limerick',
    state_code: 'LK',
    country: { name: 'Ireland', code: 'IE' },
    description: { html: '<p>Build cloud solutions.</p>' },
    type: { type: 'FullTime' },
    experience: { type: 'Senior' },
    published_date: '2026-10-01T12:00:00Z',
    compensation_tiers: [
      { interval: 'year', currency_code: 'EUR', min_value: 80000, max_value: 110000 }
    ]
  };

  const job = parseHireHiveItem(item, 'amcsgroup', 'AMCS Group');
  assert.notEqual(job, null);
  assert.deepEqual(job, {
    title: 'Senior Software Engineer',
    url: 'https://amcsgroup.hirehive.com/job/job_123',
    company: 'AMCS Group',
    location: 'Limerick, LK, Ireland',
    description: 'Build cloud solutions.',
    employment_type: 'full_time',
    seniority: 'senior',
    postedAt: Date.parse('2026-10-01T12:00:00Z'),
    salary_min: 80000,
    salary_max: 110000,
    salary_currency: 'EUR',
    salary_interval: 'year',
  });
});

test('parseHireHiveItem drops missing id or title', () => {
  assert.equal(parseHireHiveItem(null, 't', 'c'), null);
  assert.equal(parseHireHiveItem({ id: '1', title: '' }, 't', 'c'), null);
  assert.equal(parseHireHiveItem({ id: '', title: 'Title' }, 't', 'c'), null);
});
