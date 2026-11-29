import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPrice, offeredPrices, planFeatures, planById, normalizePlan, hasInstantAlerts } from '../src/lib/saas/plans.ts';
import { creditBuys, isPaidPlan } from '../src/lib/saas/limits.ts';

test('prices are the whole amount: no tax added', () => {
  assert.equal(formatPrice({ amount: 12.5, currency: 'INR', interval: 'month' }), '₹12.50');
  assert.equal(formatPrice({ amount: 149, currency: 'INR', interval: 'month' }), '₹149');
});

test('offered prices: the API sells Pro only, at its price; Plus and legacy Basic are not on sale', () => {
  const catalogue = [{ plan: 'pro' as const, interval: 'month' as const, currency: 'INR' as const, amount: 149 }];
  assert.deepEqual(offeredPrices(catalogue, 'INR', 'pro'), [{ amount: 149, currency: 'INR', interval: 'month' }]);
  assert.deepEqual(offeredPrices(catalogue, 'INR'), [{ amount: 149, currency: 'INR', interval: 'month' }]); // default is pro
  assert.deepEqual(offeredPrices(catalogue, 'INR', 'basic'), [{ amount: 149, currency: 'INR', interval: 'month' }]);
  assert.deepEqual(offeredPrices(catalogue, 'INR', 'plus'), []);
  const old = [{ interval: 'month' as const, currency: 'INR' as const, amount: 149 }]; // an API with no `plan` field: the old Pro
  assert.deepEqual(offeredPrices(old, 'INR', 'plus'), []);
  assert.deepEqual(offeredPrices(undefined, 'INR'), []); // the API failed: no price of our own
});

test('credit copy: the API number replaces the plan default; what a credit buys', () => {
  assert.ok(planFeatures(planById('pro'), 1200).includes('1,200 AI credits a month'));
  assert.ok(planFeatures(planById('plus')).includes('200 AI credits a month'));
  assert.ok(planFeatures(planById('plus')).includes('No instant alerts')); // a Plus pass bought earlier
  assert.ok(planFeatures(planById('pro')).includes('Instant alerts on new job matches'));
  assert.ok(planFeatures(planById('basic')).includes('200 AI credits a month'));
  assert.equal(creditBuys(), '2 job evaluations · 2 drafts · 3 per tailored resume · 4 extension answers');
  assert.equal(creditBuys({ answer: 0.5, tailor: 3 }), '2 job evaluations · 2 drafts · 3 per tailored resume · 2 extension answers');
});

test('plan helpers: plus is paid, plus lacks instant_alerts, pro has it, legacy basic maps to pro', () => {
  assert.equal(isPaidPlan('plus'), true);
  assert.equal(isPaidPlan('pro'), true);
  assert.equal(isPaidPlan('basic'), true);
  assert.equal(isPaidPlan('free'), false);
  assert.equal(isPaidPlan(undefined), false);

  assert.equal(hasInstantAlerts('plus'), false);
  assert.equal(hasInstantAlerts('pro'), true);
  assert.equal(hasInstantAlerts('free'), false);

  // session checks
  assert.equal(hasInstantAlerts({ subscription: { plan: 'plus' }, entitlements: ['ai_evaluate'] } as any), false);
  assert.equal(hasInstantAlerts({ subscription: { plan: 'pro' }, entitlements: ['ai_evaluate', 'instant_alerts'] } as any), true);

  // legacy basic maps to pro
  assert.equal(normalizePlan('basic'), 'pro');
  assert.equal(normalizePlan('plus'), 'plus');
  assert.equal(normalizePlan('pro'), 'pro');
  assert.equal(normalizePlan('free'), 'free');
  assert.equal(hasInstantAlerts('basic'), true);
});
