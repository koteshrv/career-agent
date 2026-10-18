import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiFailureText, allowanceLeft, capNotice, limitInfo, resetDay, resetPhrase } from '../src/lib/saas/limits.ts';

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

test('402 allowance_exhausted names the allowance and its reset; only Free gets the upgrade path', () => {
  const body = { code: 'allowance_exhausted', feature: 'draft', limit: 3, resetsAt: '2026-11-01T00:00:00Z' };
  const free = limitInfo(402, body, 'free');
  assert.equal(free?.kind, 'allowance');
  assert.equal(free?.upgrade, true);
  assert.match(free!.message, /^You have used this month’s 3 drafts\. They reset on /);
  assert.ok(free!.message.includes(resetDay(body.resetsAt)));
  assert.match(free!.message, /Upgrade to Pro/);
  const pro = limitInfo(402, { ...body, feature: 'evaluate', limit: 600 }, 'pro');
  assert.equal(pro?.upgrade, false);
  assert.match(pro!.message, /this billing month’s 600 job match evaluations/);
  assert.doesNotMatch(pro!.message, /Upgrade/);
  assert.match(limitInfo(402, { code: 'allowance_exhausted', feature: 'resume_import', limit: 1 }, 'free')!.message, /1 resume import\./);
  // An older API's 402 out_of_credits is not this.
  assert.equal(limitInfo(402, { code: 'out_of_credits' }), null);
});

test("allowanceLeft: the feature's own allowance, or the older API's shared credits", () => {
  const features = { evaluate: { used: 5, limit: 30 }, draft: { used: 3, limit: 3 } };
  assert.equal(allowanceLeft({ creditsIncluded: 45, creditsUsed: 8, features }, 'ai_evaluate'), 25);
  assert.equal(allowanceLeft({ creditsIncluded: 45, creditsUsed: 8, features }, 'ai_drafts'), 0);
  assert.equal(allowanceLeft({ creditsIncluded: 45, creditsUsed: 8, features }, 'ai_resume_import'), 0); // not sent: none
  assert.equal(allowanceLeft({ creditsIncluded: 500, creditsUsed: 13 }, 'ai_drafts'), 487);
});

test('capNotice: sign in past 20, upgrade or narrow past 200, narrow past 400', () => {
  assert.deepEqual(capNotice('sign_in', 20), {
    title: 'Sign in to see all results',
    body: 'Without an account, a search shows its first 20 results. A free account shows up to 200.',
    action: 'sign_in',
  });
  const free = capNotice('upgrade', 200);
  assert.equal(free.title, 'Upgrade to Pro to see up to 400 results per search, or narrow your search');
  assert.match(free.body, /first 200 results/);
  assert.equal(free.action, 'upgrade');
  assert.deepEqual(capNotice('narrow', 400), {
    title: 'Narrow your search',
    body: 'A search shows its first 400 results. Add a keyword, a city or a date filter to see the rest.',
    action: null,
  });
  assert.equal(capNotice('something-new', undefined).action, null);
});
