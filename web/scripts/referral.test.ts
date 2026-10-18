import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNewAccount, parseStoredRef, shareLinks } from '../src/lib/referral.ts';

test('a stored invite code lasts 30 days and must look like a code', () => {
  const at = Date.UTC(2026, 9, 1);
  const stored = (code: unknown) => JSON.stringify({ code, at });
  assert.equal(parseStoredRef(stored('7K2M9QXA'), at + 29 * 86_400_000), '7k2m9qxa');
  assert.equal(parseStoredRef(stored('7k2m9qxa'), at + 30 * 86_400_000), null);
  assert.equal(parseStoredRef(stored('../x'), at), null);
  assert.equal(parseStoredRef(stored(42), at), null);
  assert.equal(parseStoredRef('not json', at), null);
  assert.equal(parseStoredRef(null, at), null);
});

test('only an account under a day old claims', () => {
  const now = Date.UTC(2026, 9, 19, 12);
  assert.equal(isNewAccount(new Date(now - 3_600_000).toISOString(), now), true);
  assert.equal(isNewAccount(new Date(now - 25 * 3_600_000).toISOString(), now), false);
});

test('share links carry the invite URL', () => {
  const l = shareLinks('https://careeragent.fyi/?ref=abc12345', 'Try CareerAgent');
  assert.equal(l.whatsapp, 'https://wa.me/?text=Try%20CareerAgent%20https%3A%2F%2Fcareeragent.fyi%2F%3Fref%3Dabc12345');
  assert.equal(l.linkedin, 'https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fcareeragent.fyi%2F%3Fref%3Dabc12345');
  assert.match(l.x, /^https:\/\/x\.com\/intent\/post\?text=Try%20CareerAgent&url=https%3A%2F%2F/);
});

test('credits left counts the bonus on top of the pool', async () => {
  const { creditsLeft, allowanceLeft } = await import('../src/lib/saas/limits.ts');
  const usage = { creditsIncluded: 10, creditsUsed: 10, credits: { used: 10, limit: 10, bonus: 20 } };
  assert.equal(creditsLeft(usage), 20);
  assert.equal(allowanceLeft(usage, 'ai_tailor'), 10);
  assert.equal(creditsLeft({ ...usage, credits: { used: 4, limit: 10 } }), 6);
});
