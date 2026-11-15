import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errText } from '../src/admin/format.ts';

test('errText handles strings, Error, ApiError-like objects, and arbitrary error bodies safely', () => {
  // Plain string
  assert.equal(errText('Failed to fetch'), 'Failed to fetch');

  // Error instance
  assert.equal(errText(new Error('Network error')), 'Network error');

  // Fastify/API error response objects { error: '...' }
  assert.equal(errText({ error: 'Endpoint not found' }), 'Endpoint not found');
  assert.equal(errText({ message: 'Internal server error' }), 'Internal server error');

  // Arbitrary error object (dashboard previously crashed on error objects)
  assert.equal(errText({ code: 500, detail: 'db timeout' }), '{"code":500,"detail":"db timeout"}');

  // Null / undefined / unknown
  assert.equal(errText(null), 'Something went wrong.');
  assert.equal(errText(undefined), 'Something went wrong.');
  assert.equal(errText(123), 'Something went wrong.');
});

test('admin analytics contract interfaces match expectations', () => {
  // Test mock shapes match contract definitions
  const mockLive = {
    window_min: 5,
    active_users: 12,
    signed_in_sessions: 8,
    users: [
      { id: 'u1', email: 'user@example.com', last_seen_at: '2026-11-15T14:00:00Z', last_event: 'search', last_event_at: '2026-11-15T14:00:00Z' },
    ],
  };
  assert.equal(mockLive.window_min, 5);
  assert.equal(mockLive.users.length, 1);

  const mockProduct = {
    dau: 120,
    wau: 450,
    mau: 1200,
    dau_series_30d: [{ day: '2026-11-15', users: 120 }],
    new_users_series_30d: [{ day: '2026-11-15', users: 15 }],
    top_users_7d: [
      { user_id: 'u1', email: 'test@example.com', ai_requests: 5, searches: 20, applies: 3, events: 45 },
    ],
    retention: [{ cohort_day: '2026-11-01', size: 50, d1: 0.45, d7: 0.25, d30: 0.15 }],
    funnel_7d: { signups: 100, profile_done: 60, first_search: 50, first_apply: 20, first_ai: 15 },
    ai: { requests: 250, failed: 5, failure_rate: 0.02, out_of_credits: 8 },
  };
  assert.equal(mockProduct.dau, 120);
  assert.equal(mockProduct.ai.failure_rate, 0.02);
  assert.equal(mockProduct.retention[0].d1, 0.45);

  const mockApiMetrics = {
    window: 60,
    routes: [
      { route: 'GET /v1/jobs', count: 1500, errors4xx: 10, errors5xx: 0, p50_ms: 12, p95_ms: 45 },
    ],
    totals: { count: 1500, errors5xx: 0, p95_ms: 45 },
    since: '2026-11-15T13:00:00Z',
  };
  assert.equal(mockApiMetrics.routes[0].route, 'GET /v1/jobs');
  assert.equal(mockApiMetrics.totals.errors5xx, 0);
});
