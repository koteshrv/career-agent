import test from 'node:test';
import assert from 'node:assert/strict';
import hibob, {
  resolveHiBobTenant,
  assertHiBobUrl,
  formatHiBobDescription,
  parseHiBobAd,
} from '../../sources/providers/hibob.mjs';

test('id and resolveHiBobTenant / detect', () => {
  assert.equal(hibob.id, 'hibob');
  const d = hibob.detect({ careers_url: 'https://qogita.careers.hibob.com' });
  assert.deepEqual(d, { url: 'https://qogita.careers.hibob.com/jobs' });

  assert.equal(resolveHiBobTenant({ board: 'financeinmotion' }), 'financeinmotion');
  assert.equal(resolveHiBobTenant({ hibob: { tenant: 'trustpayments' } }), 'trustpayments');
  assert.equal(resolveHiBobTenant({ careers_url: 'https://evil.com/jobs' }), null);
});

test('assertHiBobUrl guards allowed hosts', () => {
  assert.equal(
    assertHiBobUrl('https://qogita.careers.hibob.com/api/job-ad'),
    'https://qogita.careers.hibob.com/api/job-ad'
  );
  assert.throws(() => assertHiBobUrl('http://qogita.careers.hibob.com/'), /forbidden url protocol/);
  assert.throws(() => assertHiBobUrl('https://evil.com/'), /forbidden url host/);
});

test('formatHiBobDescription joins 4 sections properly', () => {
  const ad = {
    description: '<p>About the role</p>',
    responsibilities: '<ul><li>Build apps</li></ul>',
    requirements: '<p>5 years exp</p>',
    benefits: '<p>Healthcare, 401k</p>',
  };
  const desc = formatHiBobDescription(ad);
  assert.match(desc, /About the role/);
  assert.match(desc, /### Responsibilities\nBuild apps/);
  assert.match(desc, /### Requirements\n5 years exp/);
  assert.match(desc, /### Benefits\nHealthcare, 401k/);
});

test('parseHiBobAd maps payload and extracts pay transparency', () => {
  const ad = {
    id: 'job-123',
    title: 'Senior Engineer',
    site: 'London',
    country: 'United Kingdom',
    workspaceType: 'Hybrid',
    publishedAt: '2026-10-10T12:00:00Z',
    payTransparencyMinSalary: 85000,
    payTransparencyMaxSalary: 105000,
    payTransparencySalaryCurrency: 'GBP',
    payTransparencySalaryPayPeriod: 'year',
    description: 'Great role',
  };

  const job = parseHiBobAd(ad, 'qogita', 'Qogita');
  assert.notEqual(job, null);
  assert.deepEqual(job, {
    title: 'Senior Engineer',
    url: 'https://qogita.careers.hibob.com/jobs/job-123',
    company: 'Qogita',
    location: 'London, United Kingdom',
    description: 'Great role',
    work_model: 'hybrid',
    postedAt: Date.parse('2026-10-10T12:00:00Z'),
    salary_min: 85000,
    salary_max: 105000,
    salary_currency: 'GBP',
    salary_interval: 'year',
  });
});
