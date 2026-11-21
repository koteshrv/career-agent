import { test } from 'node:test';
import assert from 'node:assert/strict';
import { socialProofLines } from '../src/lib/socialProof.ts';

test('shows only the counts the API disclosed', () => {
  assert.deepEqual(socialProofLines({ views: 1240, applies: null, window_days: 30 }), ['1,240 views in the last 30 days']);
  assert.deepEqual(socialProofLines({ views: 12, applies: 6 }), ['12 views in the last 30 days', '6 apply clicks']);
  assert.deepEqual(socialProofLines({ views: null, applies: null, window_days: 30 }), []);
});

test('anything that is not stats shows nothing', () => {
  for (const bad of [undefined, null, {}, { error: 'x' }, 'x', { views: 'many' }, { views: 0 }, { views: -3 }, { views: NaN }]) {
    assert.deepEqual(socialProofLines(bad as never), []);
  }
});
