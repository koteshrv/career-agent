import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pollDelay } from '../src/lib/usePoll.ts';

test('poll backs off 5s, 10s, 20s and stays at 20s', () => {
  assert.deepEqual([0, 1, 2, 3, 9].map(pollDelay), [5000, 10000, 20000, 20000, 20000]);
});
