import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toCandidateFilters,
  rankAllProgressText,
  rankAllProgressPercent,
  rankAllErrorMessage,
  isRankAllRunning,
  isRankAllReady,
  forYouEmptyText,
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
    'Ranking is queued and starts shortly. Keep browsing.'
  );
  assert.equal(
    rankAllProgressText({ scanned: 450, total_estimate: 2400 }),
    'Ranking 450 of ~2,400 jobs. Keep browsing.'
  );
  assert.equal(
    rankAllProgressText({ scanned: 1250, total_estimate: null }),
    'Ranking 1,250 jobs. Keep browsing.'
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
    'Ranking limit reached. Try again later.'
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
    'Ranking is not available right now.'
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

test('forYouEmptyText says "Ranking in progress" while a ranking is built or refreshed, else nothing', () => {
  assert.equal(forYouEmptyText({ state: 'running' })!.title, 'Ranking in progress');
  assert.match(forYouEmptyText({ state: 'running' })!.body, /first ranking/);
  assert.match(forYouEmptyText({ state: 'ready', refreshing: true })!.body, /New jobs arrived/);
  assert.equal(forYouEmptyText({ state: 'ready' }), null);
  assert.equal(forYouEmptyText({ state: 'idle' }), null);
  assert.equal(forYouEmptyText(undefined), null);
});
