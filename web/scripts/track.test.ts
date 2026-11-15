import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeErrorText,
  sanitizeProps,
  track,
  flushEvents,
  reportClientError,
  getEventQueueForTest,
  resetTrackingStateForTest,
  isDoNotTrack,
} from '../src/lib/track.ts';

beforeEach(() => {
  resetTrackingStateForTest();
});

test('sanitizeProps keeps primitives and filters out unsafe values', () => {
  const clean = sanitizeProps({
    count: 42,
    active: true,
    mode: 'test',
    email: 'user@example.com', // Contains @ -> should be skipped
    nested: { a: 1 }, // Object -> should be skipped
    empty: null, // Null -> skipped
  });

  assert.deepEqual(clean, {
    count: 42,
    active: true,
    mode: 'test',
  });
});

test('sanitizeProps handles undefined and non-objects gracefully', () => {
  assert.equal(sanitizeProps(undefined), undefined);
  assert.equal(sanitizeProps(null as unknown as Record<string, unknown>), undefined);
  assert.equal(sanitizeProps({}), undefined);
});

test('sanitizeErrorText strips query strings, emails, and tokens', () => {
  const raw = 'Error at https://api.careeragent.fyi/v1/jobs?q=engineer&token=123 for user test.name+1@gmail.com with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.t-ae and cae_sec1234567890abcdef and 0123456789abcdef0123456789abcdef';
  const sanitized = sanitizeErrorText(raw);

  assert.ok(!sanitized.includes('?q=engineer&token=123'), 'Query string stripped');
  assert.ok(sanitized.includes('?[query]'), 'Query replaced with placeholder');
  assert.ok(!sanitized.includes('test.name+1@gmail.com'), 'Email stripped');
  assert.ok(sanitized.includes('[email]'), 'Email replaced with placeholder');
  assert.ok(!sanitized.includes('Bearer eyJ'), 'Bearer token stripped');
  assert.ok(sanitized.includes('Bearer [token]'), 'Bearer replaced with placeholder');
  assert.ok(!sanitized.includes('cae_sec1234567890abcdef'), 'cae_ token stripped');
  assert.ok(!sanitized.includes('0123456789abcdef0123456789abcdef'), 'Hex hash stripped');
  assert.ok(sanitized.includes('[hash]'), 'Hash replaced with placeholder');
});

test('track queues events and can be manually flushed', async () => {
  track('search', { has_query: true });
  track('job_view', { job_id: 'job-123' });

  const queue = getEventQueueForTest();
  assert.equal(queue.length, 2);
  assert.equal(queue[0].name, 'search');
  assert.deepEqual(queue[0].props, { has_query: true });
  assert.equal(queue[1].name, 'job_view');
  assert.deepEqual(queue[1].props, { job_id: 'job-123' });

  await flushEvents();
  assert.equal(getEventQueueForTest().length, 0);
});

test('track auto-flushes when batch size reaches 20', () => {
  for (let i = 0; i < 25; i++) {
    track('job_view', { index: i });
  }

  // 20 should have been sent in the first flush, leaving 5 in queue
  const remaining = getEventQueueForTest();
  assert.equal(remaining.length, 5);
  assert.equal(remaining[0].props?.index, 20);
});

test('reportClientError throttles to max 5 per minute and dedupes messages', () => {
  let fetchCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    fetchCount++;
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    // 1. Report distinct errors up to limit
    reportClientError('Error A');
    reportClientError('Error B');
    reportClientError('Error C');
    reportClientError('Error D');
    reportClientError('Error E');
    // 6th distinct error should be throttled (> 5 in 1 minute)
    reportClientError('Error F');

    assert.equal(fetchCount, 5, 'Should have throttled at 5 requests');

    // 2. Duplicate error should be deduped
    resetTrackingStateForTest();
    fetchCount = 0;

    reportClientError('Same Error Message');
    reportClientError('Same Error Message');
    reportClientError('Same Error Message');

    assert.equal(fetchCount, 1, 'Duplicate messages must be deduped');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('track and reportClientError respect Do Not Track', () => {
  const originalNavigator = globalThis.navigator;
  let fetchCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    // Set navigator.doNotTrack = '1'
    Object.defineProperty(globalThis, 'navigator', {
      value: { doNotTrack: '1' },
      configurable: true,
      writable: true,
    });

    assert.equal(isDoNotTrack(), true);

    track('search', { has_query: true });
    assert.equal(getEventQueueForTest().length, 0, 'Should not queue event when DNT is 1');

    reportClientError('Something broke');
    assert.equal(fetchCalled, false, 'Should not report client error when DNT is 1');
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = originalFetch;
  }
});
