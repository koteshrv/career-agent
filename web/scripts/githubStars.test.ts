import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStars, starLabel, STARS_TTL_MS } from '../src/lib/githubStars.ts';

test('starLabel: plain under 1,000, one decimal to 10k, then whole thousands', () => {
  assert.equal(starLabel(0), '0');
  assert.equal(starLabel(950), '950');
  assert.equal(starLabel(1000), '1k');
  assert.equal(starLabel(1234), '1.2k');
  assert.equal(starLabel(12999), '12k');
  assert.equal(starLabel(-1), '');
  assert.equal(starLabel(NaN), '');
});

test('readStars: fresh numbers only; stale, future, corrupt or missing entries give null', () => {
  const now = 1_000_000_000_000;
  assert.equal(readStars(JSON.stringify({ n: 42, at: now - 1000 }), now), 42);
  assert.equal(readStars(JSON.stringify({ n: 42, at: now - STARS_TTL_MS - 1 }), now), null);
  assert.equal(readStars(JSON.stringify({ n: 42, at: now + 5000 }), now), null);
  assert.equal(readStars(JSON.stringify({ n: '42', at: now }), now), null);
  assert.equal(readStars('{nope', now), null);
  assert.equal(readStars(null, now), null);
});
