import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDrift, formatLag, runDuration, searchStatus } from '../src/admin/searchLogic.ts';

test('searchStatus: Down when disabled or erroring, otherwise by lag', () => {
  const ok = { enabled: true, last_error: null, lag_seconds: 10 };
  assert.equal(searchStatus(ok), 'Healthy');
  assert.equal(searchStatus({ ...ok, lag_seconds: 299 }), 'Healthy');
  assert.equal(searchStatus({ ...ok, lag_seconds: 300 }), 'Catching up');
  assert.equal(searchStatus({ ...ok, lag_seconds: 6 * 3600 - 1 }), 'Catching up');
  assert.equal(searchStatus({ ...ok, lag_seconds: 6 * 3600 }), 'Behind');
  assert.equal(searchStatus({ ...ok, lag_seconds: null }), 'Behind');
  assert.equal(searchStatus({ ...ok, last_error: 'timeout' }), 'Down');
  assert.equal(searchStatus({ ...ok, enabled: false }), 'Down');
});

test('formatLag shows h/m/s and dashes for null', () => {
  assert.equal(formatLag(null), '-');
  assert.equal(formatLag(42), '42s');
  assert.equal(formatLag(95), '1m 35s');
  assert.equal(formatLag(3725), '1h 2m');
  assert.equal(formatLag(-4), '0s');
});

test('formatDrift signs the difference and dashes for null', () => {
  assert.equal(formatDrift(null), '-');
  assert.equal(formatDrift(12), '+12');
  assert.equal(formatDrift(-3), '-3');
  assert.equal(formatDrift(0), '0');
});

test('runDuration is "-" while running and formats finished runs', () => {
  assert.equal(runDuration('2026-11-18T10:00:00Z', null), '-');
  assert.equal(runDuration('2026-11-18T10:00:00Z', '2026-11-18T10:00:00.400Z'), '<1s');
  assert.equal(runDuration('2026-11-18T10:00:00Z', '2026-11-18T10:01:30Z'), '1m 30s');
});
