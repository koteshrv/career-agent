import test from 'node:test';
import assert from 'node:assert/strict';
import { isGovOpen, DAY_MS, GOV_NO_DEADLINE_WINDOW_MS } from '../../sources/providers/_gov-expiry.mjs';

test('gov expiry: closing date wins, then 6-month window, then listed = open', () => {
  const now = Date.UTC(2026, 10, 18);
  assert.equal(isGovOpen({ closingAt: now - 2 * DAY_MS }, now), false);
  assert.equal(isGovOpen({ closingAt: now }, now), true);
  assert.equal(isGovOpen({ postedAt: now - GOV_NO_DEADLINE_WINDOW_MS + DAY_MS }, now), true);
  assert.equal(isGovOpen({ postedAt: now - GOV_NO_DEADLINE_WINDOW_MS - DAY_MS }, now), false);
  assert.equal(isGovOpen({}, now), true);
});
