import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPrice, offeredPrices, planFeatures, planById, quarterlySaving, normalizePlan, hasInstantAlerts } from '../src/lib/saas/plans.ts';
import { creditBuys, isPaidPlan } from '../src/lib/saas/limits.ts';

test('prices are the whole amount: no tax added', () => {
  assert.equal(formatPrice({ amount: 299, currency: 'INR', interval: 'month' }), '₹299');
  assert.equal(formatPrice({ amount: 799, currency: 'INR', interval: 'quarter' }), '₹799');
  assert.equal(formatPrice({ amount: 149, currency: 'INR', interval: 'month' }), '₹149');
});

test('the 3-month saving: 799 against 3 x 299 = 897', () => {
  assert.equal(quarterlySaving([{ amount: 299, currency: 'INR', interval: 'month' }, { amount: 799, currency: 'INR', interval: 'quarter' }]), 11);
});

test('offered prices per plan; an API from before Basic lists Pro only', () => {
  const catalogue = [
    { plan: 'pro' as const, interval: 'month' as const, currency: 'INR' as const, amount: 249 },
    { plan: 'plus' as const, interval: 'month' as const, currency: 'INR' as const, amount: 149 },
    { plan: 'basic' as const, interval: 'month' as const, currency: 'INR' as const, amount: 249 },
  ];
  assert.deepEqual(offeredPrices(catalogue, 'INR', 'plus'), [{ amount: 149, currency: 'INR', interval: 'month' }]);
  assert.deepEqual(offeredPrices(catalogue, 'INR', 'pro'), [{ amount: 249, currency: 'INR', interval: 'month' }]);
  assert.deepEqual(offeredPrices(catalogue, 'INR'), [{ amount: 249, currency: 'INR', interval: 'month' }]); // default is pro
  assert.deepEqual(offeredPrices(catalogue, 'INR', 'basic'), [{ amount: 249, currency: 'INR', interval: 'month' }]);
  const old = [{ interval: 'month' as const, currency: 'INR' as const, amount: 299 }];
  assert.deepEqual(offeredPrices(old, 'INR', 'plus'), []);
  assert.deepEqual(offeredPrices(undefined, 'INR'), []); // the API failed: no price of our own
});

test('credit copy: the API number replaces the plan default; what a credit buys', () => {
  assert.ok(planFeatures(planById('pro'), 1200).includes('1,200 AI credits a month'));
  assert.ok(planFeatures(planById('plus')).includes('200 AI credits a month'));
  assert.ok(planFeatures(planById('plus')).includes('No instant alerts'));
  assert.ok(planFeatures(planById('pro')).includes('Instant alerts on new job matches'));
  assert.ok(planFeatures(planById('basic')).includes('400 AI credits a month'));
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
