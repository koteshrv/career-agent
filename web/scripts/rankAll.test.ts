import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toCandidateFilters,
  rankAllProgressText,
  rankAllProgressPercent,
  rankAllErrorMessage,
  isRankAllRunning,
  isRankAllReady,
} from '../src/lib/rankAll.ts';

test('toCandidateFilters maps toolbar filters to API candidateParams', () => {
  assert.deepEqual(toCandidateFilters({}), {});
  assert.deepEqual(
    toCandidateFilters({
      q: 'react engineer',
      company: 'Acme',
      country: 'IN',
      workplace: 'remote',
      date: 'week',
    }),
    {
      q: 'react engineer',
      company: 'Acme',
      country: 'IN',
      workplace_type: 'remote',
      posted_within_days: 7,
    }
  );
  assert.deepEqual(
    toCandidateFilters({ date: '24h', workplace: 'hybrid' }),
    { posted_within_days: 1, workplace_type: 'hybrid' }
  );
  assert.deepEqual(
    toCandidateFilters({ date: 'month' }),
    { posted_within_days: 30 }
  );
});

test('rankAllProgressText produces readable progress lines', () => {
  assert.equal(
    rankAllProgressText(null),
    'Ranking matching jobs. This takes a few minutes; you can keep browsing.'
  );
  assert.equal(
    rankAllProgressText({ scanned: 450, total_estimate: 2400 }),
    'Ranking 450 of ~2,400 jobs. This takes a few minutes; you can keep browsing.'
  );
  assert.equal(
    rankAllProgressText({ scanned: 1250, total_estimate: null }),
    'Ranking 1,250 jobs. This takes a few minutes; you can keep browsing.'
  );
});

test('rankAllProgressPercent calculates bounded percentage', () => {
  assert.equal(rankAllProgressPercent(null), 10);
  assert.equal(rankAllProgressPercent({ scanned: 1200, total_estimate: 2400 }), 50);
  assert.equal(rankAllProgressPercent({ scanned: 1, total_estimate: 2400 }), 5);
  assert.equal(rankAllProgressPercent({ scanned: 2500, total_estimate: 2400 }), 100);
});

test('rankAllErrorMessage maps error codes and statuses to plain words', () => {
  // 429 builder_busy
  assert.equal(
    rankAllErrorMessage({ status: 429, code: 'builder_busy', message: 'busy, try again in a minute' }),
    'The ranking builder is busy right now. Try again in a minute.'
  );
  assert.equal(
    rankAllErrorMessage({ status: 429, code: 'rate_limited', message: 'busy, try again in a minute' }),
    'The ranking builder is busy right now. Try again in a minute.'
  );

  // 429 daily_limit
  assert.equal(
    rankAllErrorMessage({ status: 429, code: 'daily_limit', message: 'Daily rank-all limit reached (3 builds per 24 hours).' }),
    'Daily ranking limit reached (3 builds per day). Try again tomorrow.'
  );

  // 409 conflict / build_in_progress
  assert.equal(
    rankAllErrorMessage({ status: 409, code: 'conflict' }),
    'A ranking build is already in progress for your account.'
  );
  assert.equal(
    rankAllErrorMessage({ status: 409, code: 'build_in_progress' }),
    'A ranking build is already in progress for your account.'
  );

  // 403 upgrade_required
  assert.equal(
    rankAllErrorMessage({ status: 403, code: 'upgrade_required' }),
    'Scores every job that passes your filters, not just the closest 1,000. Plus and Pro.'
  );

  // Generic fallback
  assert.equal(
    rankAllErrorMessage(null),
    'Ranking failed. Try again in a moment.'
  );
});

test('isRankAllRunning and isRankAllReady check status state', () => {
  assert.equal(isRankAllRunning({ state: 'running' }), true);
  assert.equal(isRankAllRunning({ state: 'idle' }), false);
  assert.equal(isRankAllRunning(null), false);

  assert.equal(isRankAllReady({ state: 'ready' }), true);
  assert.equal(isRankAllReady({ state: 'running' }), false);
  assert.equal(isRankAllReady(null), false);
});
