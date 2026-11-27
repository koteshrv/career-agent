import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPaidPlan, aiFailureText, allowanceLeft, cannotRecur, capNotice, limitInfo, resetDay, resetPhrase } from '../src/lib/saas/limits.ts';

test('resume_limit: free gets the upgrade path, Pro is told to delete one', () => {
  const free = limitInfo(409, { code: 'resume_limit', limit: 1 }, 'free');
  assert.equal(free?.kind, 'resume_limit');
  assert.equal(free?.upgrade, true);
  assert.match(free!.message, /keeps 1 resume\b/);
  assert.match(free!.message, /Delete it to add another/);
  const pro = limitInfo(409, { code: 'resume_limit', limit: 10 }, 'pro');
  assert.equal(pro?.upgrade, false);
  assert.match(pro!.message, /up to 10 resumes\. Delete one/);
  // No limit in the body: the plan's own count.
  assert.match(limitInfo(409, { code: 'resume_limit' }, 'pro')!.message, /up to 10/);
  assert.match(limitInfo(409, { code: 'resume_limit' }, 'free')!.message, /keeps 10 resumes/);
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

test('a self-hosted server with no AI provider points at Settings, with no upgrade', () => {
  const none = limitInfo(503, { code: 'ai_not_configured' });
  assert.equal(none?.upgrade, false);
  assert.match(none!.message, /Settings → Self-host/);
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
  assert.match(free!.message, /Get Pro for 200 AI credits a month/);
  const pro = limitInfo(402, { ...body, feature: 'evaluate', limit: 600 }, 'pro');
  assert.equal(pro?.upgrade, false);
  assert.match(pro!.message, /this billing month’s 600 job match evaluations/);
  assert.doesNotMatch(pro!.message, /Upgrade/);
  assert.match(limitInfo(402, { code: 'allowance_exhausted', feature: 'resume_import', limit: 1 }, 'free')!.message, /1 resume import\./);
});

test('402 out_of_credits says what was needed and what is left; only Free gets the upgrade path', () => {
  const body = { code: 'out_of_credits', needed: 2, left: 0.5, resetsAt: '2026-11-01T00:00:00Z' };
  const free = limitInfo(402, body, 'free');
  assert.equal(free?.upgrade, true);
  assert.match(free!.message, /^This needs 2 AI credits and you have 0\.5 left\. Credits reset on /);
  assert.match(free!.message, /Get Pro for 200 AI credits a month\.$/);
  assert.doesNotMatch(limitInfo(402, body, 'basic')!.message, /Get Pro|Upgrade/);
  const pro = limitInfo(402, { ...body, needed: 1 }, 'pro');
  assert.equal(pro?.upgrade, false);
  assert.match(pro!.message, /^This needs 1 AI credit and/);
  // The oldest API's out_of_credits carries neither number.
  assert.match(limitInfo(402, { code: 'out_of_credits' })!.message, /^You have used this month’s AI credits\. Get Pro/);
});

test('resume_limit for the paid plan says the account limit', () => {
  assert.match(limitInfo(409, { code: 'resume_limit', limit: 10 }, 'basic')!.message, /^Your account keeps up to 10 resumes\./);
});

test('allowanceLeft on the credit pool: calls that still fit at their weight', () => {
  const usage = { creditsIncluded: 10, creditsUsed: 9.5, credits: { used: 9.5, limit: 10 } };
  assert.equal(allowanceLeft(usage, 'ai_drafts'), 1);
  assert.equal(allowanceLeft(usage, 'ai_tailor'), 0); // needs 1
  assert.equal(allowanceLeft(usage, 'answer'), 2);
  assert.equal(allowanceLeft({ ...usage, weights: { tailor: 0.5 } }, 'ai_tailor'), 1);
});

test("allowanceLeft: the feature's own allowance, or the older API's shared credits", () => {
  const features = { evaluate: { used: 5, limit: 30 }, draft: { used: 3, limit: 3 } };
  assert.equal(allowanceLeft({ creditsIncluded: 45, creditsUsed: 8, features }, 'ai_evaluate'), 25);
  assert.equal(allowanceLeft({ creditsIncluded: 45, creditsUsed: 8, features }, 'ai_drafts'), 0);
  assert.equal(allowanceLeft({ creditsIncluded: 45, creditsUsed: 8, features }, 'ai_resume_import'), 0); // not sent: none
  assert.equal(allowanceLeft({ creditsIncluded: 500, creditsUsed: 13 }, 'ai_drafts'), 487);
});

test('capNotice: every cap says narrow; signed out also mentions the higher daily limit', () => {
  const anon = capNotice('sign_in', 100);
  assert.equal(anon.title, 'Narrow your search');
  assert.match(anon.body, /first 100 results.*keep bots out/);
  assert.equal(anon.action, 'sign_in');
  const free = capNotice('upgrade', 200);
  assert.match(free.title, /end of your plan/);
  assert.match(free.body, /first 200 results.*Upgrade/);
  assert.equal(free.action, 'upgrade');
  assert.deepEqual(capNotice('narrow', 400), {
    title: 'Narrow your search',
    body: 'A search shows its first 400 results. Add a keyword, a city or a date filter to see the rest.',
    action: null,
  });
  assert.equal(capNotice('something-new', undefined).action, null);
});

test('cannotRecur spots a card that cannot hold a recurring mandate', () => {
  assert.equal(cannotRecur({ error: { description: 'This card is not eligible for recurring payments' } }), true);
  assert.equal(cannotRecur({ error: { description: 'Payment failed', reason: 'recurring_not_supported' } }), true);
  assert.equal(cannotRecur({ error: { description: 'Your payment was declined by the bank' } }), false);
  assert.equal(cannotRecur({}), false);
});

test('beta: credit and daily limits read as one plain message, no numbers or upgrade', () => {
  const msg = 'You\u2019ve reached today\u2019s limit for this. Try again tomorrow.';
  for (const [s, b] of [[402, { code: 'out_of_credits', needed: 2, left: 1 }], [402, { code: 'allowance_exhausted', limit: 5 }], [429, { code: 'ai_limit', resets_at: '2026-10-21T00:00:00Z' }]] as const) {
    assert.deepEqual(limitInfo(s, b, 'beta')?.message, msg);
    assert.equal(limitInfo(s, b, 'beta')?.upgrade, false);
  }
});

test('isPaidPlan: plus, basic and pro count as paid, free and unknown do not', () => {
  assert.equal(isPaidPlan('plus'), true);
  assert.equal(isPaidPlan('basic'), true);
  assert.equal(isPaidPlan('pro'), true);
  assert.equal(isPaidPlan('beta'), true);
  assert.equal(isPaidPlan('free'), false);
  assert.equal(isPaidPlan(undefined), false);
  assert.equal(isPaidPlan(null), false);
});
