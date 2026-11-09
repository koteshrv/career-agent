import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCompanyBlocked, filterBlockedJobs } from '../src/lib/blockedCompanies.ts';
import { passes } from '../src/lib/searchFilters.ts';
import { appliedFilters } from '../src/lib/appliedFilters.ts';
import type { Job } from '../src/lib/api.ts';

const makeJob = (overrides: Partial<Job> = {}): Job =>
  ({
    id: 'test-job-1',
    company: 'Acme Corp',
    title: 'Software Engineer',
    location: 'Bengaluru',
    url: 'https://example.com/job/1',
    created_at: '2026-11-01T00:00:00Z',
    ...overrides,
  } as Job);

test('isCompanyBlocked matches case-insensitively and trims whitespace', () => {
  const blocked = ['Infosys', 'Wipro Technologies', 'Tata Consultancy Services'];

  assert.equal(isCompanyBlocked('Infosys', blocked), true);
  assert.equal(isCompanyBlocked('infosys', blocked), true);
  assert.equal(isCompanyBlocked('  INFOSYS  ', blocked), true);
  assert.equal(isCompanyBlocked('WIPRO TECHNOLOGIES', blocked), true);
  assert.equal(isCompanyBlocked('Google', blocked), false);
  assert.equal(isCompanyBlocked(null, blocked), false);
  assert.equal(isCompanyBlocked(undefined, blocked), false);
  assert.equal(isCompanyBlocked('', blocked), false);
  assert.equal(isCompanyBlocked('Infosys', []), false);
});

test('filterBlockedJobs excludes postings from blocked companies and retains others', () => {
  const jobs: Job[] = [
    makeJob({ id: '1', company: 'Acme Corp' }),
    makeJob({ id: '2', company: 'Spam Co' }),
    makeJob({ id: '3', company: 'acme corp' }),
    makeJob({ id: '4', company: 'Hiring Agency' }),
    makeJob({ id: '5', company: 'Legit Startup' }),
  ];

  const blocked = ['Acme Corp', 'Hiring Agency'];
  const filtered = filterBlockedJobs(jobs, blocked);

  assert.equal(filtered.length, 2);
  assert.deepEqual(filtered.map((j) => j.id), ['2', '5']);
  assert.deepEqual(filterBlockedJobs(jobs, []), jobs);
});

test('passes() drops jobs matching blocked companies', () => {
  const job = makeJob({ company: 'Bad Employer' });
  const sp = new URLSearchParams();

  assert.equal(passes(job, sp, ['Bad Employer']), false);
  assert.equal(passes(job, sp, ['bad employer']), false);
  assert.equal(passes(job, sp, ['Good Employer']), true);
  assert.equal(passes(job, sp, []), true);
});

test('passes() applies minimum pay floor correctly', () => {
  const sp12 = new URLSearchParams({ salary_lpa_min: '12' });

  // Job with no salary data is kept (facts missing never exclude)
  const jobNoSalary = makeJob();
  assert.equal(passes(jobNoSalary, sp12), true);

  // Job with 10 LPA (< 12) is dropped
  const job10 = makeJob({
    country_code: 'IN',
    structured_metadata: { salary_min: 1_000_000, currency: 'INR', salary_period: 'year' },
  });
  assert.equal(passes(job10, sp12), false);

  // Job with 15 LPA (>= 12) is kept
  const job15 = makeJob({
    country_code: 'IN',
    structured_metadata: { salary_min: 1_500_000, currency: 'INR', salary_period: 'year' },
  });
  assert.equal(passes(job15, sp12), true);

  // Job with range 10-14 LPA covers 12 LPA -> kept
  const jobRange1014 = makeJob({
    country_code: 'IN',
    structured_metadata: { salary_min: 1_000_000, salary_max: 1_400_000, currency: 'INR', salary_period: 'year' },
  });
  assert.equal(passes(jobRange1014, sp12), true);

  // Job with range 8-11 LPA (max 11 < 12) -> dropped
  const jobRange811 = makeJob({
    country_code: 'IN',
    structured_metadata: { salary_min: 800_000, salary_max: 1_100_000, currency: 'INR', salary_period: 'year' },
  });
  assert.equal(passes(jobRange811, sp12), false);

  // Fallback to salary_min param if present
  const spFallback = new URLSearchParams({ salary_min: '15' });
  assert.equal(passes(job10, spFallback), false);
  assert.equal(passes(job15, spFallback), true);
});

test('appliedFilters generates pills for blocked companies with onRemove callback', () => {
  let removed = '';
  const sp = new URLSearchParams('workplace_type=remote');
  const filters = appliedFilters(sp, undefined, {
    blockedCompanies: ['BadCorp', 'SpamLLC'],
    onRemoveBlockedCompany: (c) => {
      removed = c;
    },
  });

  assert.ok(filters.some((f) => f.id === 'blocked:badcorp' && f.label === 'Hide: BadCorp' && f.source === 'hidden'));
  assert.ok(filters.some((f) => f.id === 'blocked:spamllc' && f.label === 'Hide: SpamLLC' && f.source === 'hidden'));

  const badCorpFilter = filters.find((f) => f.id === 'blocked:badcorp');
  badCorpFilter?.onRemove?.();
  assert.equal(removed, 'BadCorp');
});

test('appliedFilters generates pill for pay-floor and drops it on removal', () => {
  const sp = new URLSearchParams('salary_lpa_min=15');
  const filters = appliedFilters(sp);

  const payFilter = filters.find((f) => f.id === 'salary_lpa_min,salary_lpa_max');
  assert.ok(payFilter);
  assert.equal(payFilter.label, '₹15+ LPA');
  assert.equal(payFilter.source, 'search');

  const withoutPay = payFilter.without(sp);
  assert.equal(withoutPay.has('salary_lpa_min'), false);
});
