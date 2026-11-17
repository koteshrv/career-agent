import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isRetryableFeedError,
  isSearchUnavailableError,
  computeRetryDelay,
  canRetryFeed,
  saveLastFeed,
  loadLastFeed,
  clearLastFeed,
  MAX_FEED_RETRY_ATTEMPTS,
  MAX_TOTAL_RETRY_TIME_MS,
  FEED_STORAGE_KEY,
} from '../src/lib/feedRetry.ts';
import type { JobsResponse } from '../src/lib/api.ts';

test('isRetryableFeedError identifies 503 and busy code as retryable', () => {
  // 503 with body code busy
  assert.equal(isRetryableFeedError({ status: 503, code: 'busy' }), true);
  // 503 with code search_unavailable
  assert.equal(isRetryableFeedError({ status: 503, code: 'search_unavailable' }), true);
  // Plain 503 status
  assert.equal(isRetryableFeedError({ status: 503 }), true);
  // Code busy without status
  assert.equal(isRetryableFeedError({ code: 'busy' }), true);
  // Code search_unavailable without status
  assert.equal(isRetryableFeedError({ code: 'search_unavailable' }), true);
});

test('isSearchUnavailableError identifies 503 with code search_unavailable', () => {
  assert.equal(isSearchUnavailableError({ status: 503, code: 'search_unavailable' }), true);
  assert.equal(isSearchUnavailableError({ code: 'search_unavailable' }), true);
  assert.equal(isSearchUnavailableError({ status: 503, code: 'busy' }), false);
  assert.equal(isSearchUnavailableError({ status: 500 }), false);
  assert.equal(isSearchUnavailableError(null), false);
  assert.equal(isSearchUnavailableError(undefined), false);
});

test('isRetryableFeedError identifies server errors (5xx) as retryable', () => {
  assert.equal(isRetryableFeedError({ status: 500 }), true);
  assert.equal(isRetryableFeedError({ status: 502 }), true);
  assert.equal(isRetryableFeedError({ status: 504 }), true);
});

test('isRetryableFeedError identifies network errors as retryable', () => {
  // TypeError: Failed to fetch (browser standard)
  assert.equal(isRetryableFeedError(new TypeError('Failed to fetch')), true);
  // Error with NetworkError name
  const netErr = new Error('Connection failed');
  netErr.name = 'NetworkError';
  assert.equal(isRetryableFeedError(netErr), true);
  // Code network_error
  assert.equal(isRetryableFeedError({ code: 'network_error' }), true);
  // Generic network error message
  assert.equal(isRetryableFeedError(new Error('Network request failed')), true);
  assert.equal(isRetryableFeedError(new Error('Load failed')), true);
});

test('isRetryableFeedError rejects 4xx client errors as non-retryable', () => {
  assert.equal(isRetryableFeedError({ status: 400 }), false);
  assert.equal(isRetryableFeedError({ status: 401 }), false);
  assert.equal(isRetryableFeedError({ status: 403 }), false);
  assert.equal(isRetryableFeedError({ status: 404 }), false);
  assert.equal(isRetryableFeedError({ status: 422 }), false);
  assert.equal(isRetryableFeedError({ status: 429 }), false);
  assert.equal(isRetryableFeedError({ status: 429, daily: true }), false);
});

test('isRetryableFeedError rejects null, undefined, and non-retryable errors', () => {
  assert.equal(isRetryableFeedError(null), false);
  assert.equal(isRetryableFeedError(undefined), false);
  assert.equal(isRetryableFeedError('unknown string error'), false);
  assert.equal(isRetryableFeedError(new Error('Invalid JSON input')), false);
  assert.equal(isRetryableFeedError({ status: 200 }), false);
});

test('computeRetryDelay honors Retry-After header when present', () => {
  // 5 seconds from Retry-After, zero jitter
  const delay5 = computeRetryDelay(1, 5, { jitterFn: () => 0 });
  assert.equal(delay5, 5000);

  // 12 seconds from Retry-After, with 50% jitter (+500ms)
  const delay12 = computeRetryDelay(2, 12, { jitterFn: () => 0.5 });
  assert.equal(delay12, 12500);

  // Retry-After wins over attempt number
  const delayRetryAfter4 = computeRetryDelay(4, 7, { jitterFn: () => 0 });
  assert.equal(delayRetryAfter4, 7000);
});

test('computeRetryDelay applies exponential backoff when Retry-After is absent', () => {
  // Attempt 1: 5s base, 0 jitter
  assert.equal(computeRetryDelay(1, null, { jitterFn: () => 0 }), 5000);
  // Attempt 2: 10s, 0 jitter
  assert.equal(computeRetryDelay(2, null, { jitterFn: () => 0 }), 10000);
  // Attempt 3: 20s, 0 jitter
  assert.equal(computeRetryDelay(3, null, { jitterFn: () => 0 }), 20000);
  // Attempt 4: capped at 30s maxDelay, 0 jitter
  assert.equal(computeRetryDelay(4, null, { jitterFn: () => 0 }), 30000);
});

test('computeRetryDelay adds jitter to avoid thundering herd', () => {
  const dMin = computeRetryDelay(1, null, { jitterFn: () => 0 });
  const dMax = computeRetryDelay(1, null, { jitterFn: () => 1 });
  assert.equal(dMin, 5000);
  assert.equal(dMax, 6000);
});

test('canRetryFeed stops after 4 attempts or capped total time', () => {
  const err503 = { status: 503, code: 'busy' };

  // Attempts 1 to 4 are allowed
  assert.equal(canRetryFeed(1, 0, err503), true);
  assert.equal(canRetryFeed(2, 5000, err503), true);
  assert.equal(canRetryFeed(3, 15000, err503), true);
  assert.equal(canRetryFeed(4, 35000, err503), true);

  // Attempt 5 exceeds max attempts (4)
  assert.equal(canRetryFeed(5, 45000, err503), false);

  // Total elapsed time at or above 60,000ms stops retrying
  assert.equal(canRetryFeed(2, MAX_TOTAL_RETRY_TIME_MS, err503), false);
  assert.equal(canRetryFeed(2, 65000, err503), false);

  // Non-retryable error never retries
  assert.equal(canRetryFeed(1, 0, { status: 404 }), false);
  assert.equal(canRetryFeed(1, 0, { status: 429 }), false);
});

test('feedCache saves, loads, and round-trips to sessionStorage', () => {
  const mockStorage: Record<string, string> = {};
  const storage = {
    getItem: (k: string) => mockStorage[k] ?? null,
    setItem: (k: string, v: string) => { mockStorage[k] = v; },
    removeItem: (k: string) => { delete mockStorage[k]; },
  } as unknown as Storage;

  clearLastFeed(storage);

  const sampleFeed: JobsResponse = {
    jobs: [
      { id: 'j1', title: 'Staff Engineer', company: 'Acme', location: 'Remote', url: 'https://example.com/1' },
      { id: 'j2', title: 'Data Scientist', company: 'Beta', location: 'Bangalore', url: 'https://example.com/2' },
    ],
    total: 2,
    has_more: false,
    offset: 0,
    limit: 20,
  };

  saveLastFeed('default', sampleFeed, storage);

  // Saved in storage
  assert.ok(mockStorage[FEED_STORAGE_KEY]);

  // Loads from memory/storage
  const loaded = loadLastFeed('default', storage);
  assert.equal(loaded?.jobs?.length, 2);
  assert.equal(loaded?.jobs[0].id, 'j1');

  // Can load with fallback when key omitted
  const loadedFallback = loadLastFeed(undefined, storage);
  assert.equal(loadedFallback?.jobs?.length, 2);

  // Clear removes from both
  clearLastFeed(storage);
  assert.equal(mockStorage[FEED_STORAGE_KEY], undefined);
  assert.equal(loadLastFeed('default', storage), null);
});

test('feedCache handles broken storage gracefully without throwing', () => {
  const throwingStorage = {
    getItem: () => { throw new Error('SecurityError: Access denied'); },
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => { throw new Error('SecurityError: Access denied'); },
  } as unknown as Storage;

  const sampleFeed: JobsResponse = {
    jobs: [{ id: 'j3', title: 'Lead SRE', company: 'Gamma', location: null, url: 'https://example.com/3' }],
    total: 1,
    has_more: false,
    offset: 0,
    limit: 20,
  };

  // Does not throw on write
  saveLastFeed('k1', sampleFeed, throwingStorage);

  // In-memory cache still works
  const loaded = loadLastFeed('k1', throwingStorage);
  assert.equal(loaded?.jobs?.length, 1);
  assert.equal(loaded?.jobs[0].id, 'j3');

  // Does not throw on clear
  clearLastFeed(throwingStorage);
});
