import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiFailureText, limitInfo, resetPhrase } from '../src/lib/saas/limits.ts';

test('resume_limit: free gets the upgrade path, Pro is told to delete one', () => {
  const free = limitInfo(409, { code: 'resume_limit', limit: 1 }, 'free');
  assert.equal(free?.kind, 'resume_limit');
  assert.equal(free?.upgrade, true);
  assert.match(free!.message, /keeps 1 resume\b/);
  assert.match(free!.message, /up to 4/);
  const pro = limitInfo(409, { code: 'resume_limit', limit: 4 }, 'pro');
  assert.equal(pro?.upgrade, false);
  assert.match(pro!.message, /up to 4 resumes\. Delete one/);
  // No limit in the body: the plan's own count.
  assert.match(limitInfo(409, { code: 'resume_limit' }, 'pro')!.message, /up to 4/);
});

test('ai_limit says which cap and when it resets', () => {
  const now = new Date('2026-10-18T10:00:00');
  const later = new Date('2026-10-18T18:30:00');
  const daily = limitInfo(429, { code: 'ai_limit', scope: 'daily', resets_at: later.toISOString() }, 'pro', now);
  assert.equal(daily?.kind, 'ai_limit');
  assert.equal(daily?.upgrade, false);
  assert.match(daily!.message, /today’s AI limit/);
  assert.ok(daily!.message.includes(`resets ${resetPhrase(later.toISOString(), now)}`));
  assert.match(resetPhrase(later.toISOString(), now), /^at /);
  const monthly = limitInfo(429, { code: 'ai_limit', scope: 'monthly', resets_at: '2026-11-01T00:00:00Z' }, 'pro', now);
  assert.match(monthly!.message, /this month’s AI budget/);
  assert.match(resetPhrase('2026-11-01T00:00:00Z', now), /^on /);
  assert.match(limitInfo(429, { code: 'ai_limit' })!.message, /resets soon/);
});

test('ai_paused is a plain notice; anything else is not a limit', () => {
  const paused = limitInfo(503, { code: 'ai_paused' });
  assert.equal(paused?.kind, 'ai_paused');
  assert.equal(paused?.upgrade, false);
  assert.equal(limitInfo(429, { code: 'daily_quota' }), null);
  assert.equal(limitInfo(503, {}), null);
  assert.equal(limitInfo(409, { code: 'other' }), null);
  assert.equal(resetPhrase('not a date'), '');
});

test('a failed AI answer shows the server message and when it resets', () => {
  const now = new Date('2026-10-18T10:00:00');
  assert.equal(aiFailureText(401, {}, 'Sign in to use AI features.'), 'Sign in to use AI.');
  assert.equal(aiFailureText(503, { code: 'ai_paused' }, 'AI is paused.', now), 'AI is paused.');
  const out = aiFailureText(402, { resetsAt: '2026-10-18T23:30:00' }, 'You have used today’s answers.', now);
  assert.match(out, /^You have used today’s answers\. It resets at 11:30/);
});
