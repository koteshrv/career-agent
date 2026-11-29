import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shownScore, sortByShownScore } from '../src/lib/shownScore.ts';

test('shown score: AI score in 0-100, else the estimate, else none', () => {
  assert.equal(shownScore({ score: 3.5 }, { match: 10 }), 70);
  assert.equal(shownScore(undefined, { match: 35.4 }), 35);
  assert.equal(shownScore(undefined, {}), null);
});

test('sorting mixes AI and estimated scores, best first, unscored last and stable', () => {
  const rows = [{ id: 'a', s: 35 }, { id: 'b', s: 27 }, { id: 'c', s: 68 }, { id: 'd', s: null }, { id: 'e', s: 55 }, { id: 'f', s: null }];
  assert.deepEqual(sortByShownScore(rows, (r) => r.s).map((r) => r.id), ['c', 'e', 'a', 'b', 'd', 'f']);
});
