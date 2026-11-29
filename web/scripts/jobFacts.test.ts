import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staleSignal, freshness, locationSummary, salaryLpa, jobChips, applyTarget, allowJobPostingLd, sourceCredit, applyKind } from '../src/lib/jobFacts.ts';
import type { Job } from '../src/lib/api.ts';

const job = (o: Partial<Job> = {}): Job => ({ id: '1', company: 'Acme', title: 'Dev', location: null, url: 'https://acme/1', created_at: '2026-10-01T00:00:00Z', ...o });
const now = Date.parse('2026-10-24T12:00:00Z');

test('freshness', () => {
  const f = freshness(job({ posted_at: '2026-10-22T08:00:00Z', last_verified_at: '2026-10-24T01:00:00Z' }), now);
  assert.match(f.posted!, /^Posted 2d ago · /);
  assert.match(freshness(job({ posted_at: null, created_at: '2026-10-22T08:00:00Z' }), now).posted!, /^Added 2d ago · /);
  assert.equal(f.checked, 'Still open · checked today');
  assert.equal(freshness(job({ posted_at: '2026-10-22T08:00:00Z', last_verified_at: '2026-09-01T00:00:00Z' }), now).checked, null);
});

test('row shows relative time only; exact date is separate; stale cue is picked from signals', () => {
  const f = freshness(job({ posted_at: '2026-10-22T08:00:00Z' }), now);
  assert.equal(f.ago, 'Posted 2d ago');
  assert.ok(f.exact);
  assert.equal(staleSignal(job({ signals: [{ code: 'x', text: 'Wide pay range' }, { code: 'old', text: 'Posted over 60 days ago' }] }))?.text, 'Posted over 60 days ago');
  assert.equal(staleSignal(job()), null);
});

test('grouped locations', () => {
  const l = locationSummary(job({ location: 'Pune', group_size: 14, group_locations: ['Bengaluru, Karnataka, India', 'Pune', 'Chennai'] }));
  assert.equal(l, 'Bengaluru, Pune +12');
  assert.equal(locationSummary(job({ location: 'Noida' })), 'Noida');
  assert.equal(locationSummary(job({ location: 'unknown' })), null);
});

test('salary shows LPA only when known', () => {
  const m = (structured_metadata: Job['structured_metadata']) => salaryLpa(job({ country_code: 'IN', structured_metadata }));
  assert.deepEqual(m({ salary_min: 1200000, salary_max: 1800000, currency: 'INR', salary_period: 'year' }), [12, 18]);
  assert.deepEqual(m({ salary_min: 100000, currency: 'INR', salary_period: 'month' }), [12, null]);
  assert.equal(m({ salary_min: 120000, currency: 'USD', salary_period: 'year' }), null);
  assert.equal(m(undefined), null);
});

test('chips degrade to nothing without data', () => {
  assert.deepEqual(jobChips(job()), []);
  const c = jobChips(job({ company_type: 'gcc', apply_process: 'Easy apply', structured_metadata: { yoe_min: 3, yoe_max: 5, seniority: 'senior', notice_period_days: 0 } }));
  assert.deepEqual(c.map((x) => x.label), ['3–5 yrs', 'Senior', 'Immediate joiners', 'GCC', 'Easy apply']);
  assert.equal(applyKind(job({ structured_metadata: { site_fields: { apply_process: 'login required' } } })), 'account');
});

test('credited sources', () => {
  const j = job({ source: 'himalayas', source_url: 'https://himalayas.app/j/1', apply_url: 'https://x/apply' });
  assert.equal(applyTarget(j), 'https://himalayas.app/j/1');
  assert.equal(sourceCredit(j)?.text, 'via Himalayas');
  assert.equal(allowJobPostingLd(j), false);
  assert.equal(allowJobPostingLd(job({ source: 'weworkremotely' })), true);
  assert.equal(applyTarget(job({ apply_url: 'https://x/apply' })), 'https://x/apply');
});

import { applyDraft, draftFrom } from '../src/lib/onboarding.ts';
import { DEFAULT_PROFILE } from '../src/types/profile.ts';

test('onboarding draft round-trips into profile and search defaults', () => {
  const p = { ...DEFAULT_PROFILE, headline: 'Backend Engineer', skills: ['Java', 'AWS'], location: 'Pune, India', experiences: [{ id: '1', company: 'A', role: 'SDE', startDate: '2020-01-01', endDate: '', current: true, description: '' }] };
  const d = draftFrom(p);
  assert.equal(d.cities, 'Pune');
  assert.ok(Number(d.years) >= 5);
  const out = applyDraft(p, { ...d, notice: '30', ctc: '25', years: '0' });
  assert.equal(out.profile.noticePeriodDays, 30);
  assert.equal(out.profile.expectedCtcLpa, 25);
  assert.equal(out.profile.isFresher, true);
  assert.deepEqual(out.defaults, { roles: 'Backend Engineer', keywords: 'Java, AWS', excludes: '', location: 'Pune' });
});

import { candidateParams } from '../src/lib/matchEstimate.ts';
test('below_min is asked for on the first page only', () => {
  assert.match(candidateParams({ below_min: 20 }, 50, 0), /below_min=20/);
  assert.doesNotMatch(candidateParams({ below_min: 20 }, 50, 50), /below_min/);
});
