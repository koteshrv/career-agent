import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCompanyBlocked, filterBlockedJobs } from '../src/lib/blockedCompanies.ts';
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

test('appliedFilters generates pills for blocked companies with onRemove callback', () => {
  let removed = '';
  const sp = new URLSearchParams('workplace_type=remote');
  const filters = appliedFilters(sp, undefined, {
    blockedCompanies: ['BadCorp', 'SpamLLC'],
    onRemoveBlockedCompany: (c) => {
      removed = c;
    },
  });

  assert.ok(filters.some((f) => f.id === 'blocked:badcorp' && f.label === 'Hidden: BadCorp'));
  assert.ok(filters.some((f) => f.id === 'blocked:spamllc' && f.label === 'Hidden: SpamLLC'));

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

  const withoutPay = payFilter.without(sp);
  assert.equal(withoutPay.has('salary_lpa_min'), false);
});
