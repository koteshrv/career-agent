import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPrice, offeredPrices, planFeatures, planById, quarterlySaving } from '../src/lib/saas/plans.ts';
import { creditBuys } from '../src/lib/saas/limits.ts';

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
    { plan: 'pro' as const, interval: 'month' as const, currency: 'INR' as const, amount: 299 },
    { plan: 'pro' as const, interval: 'quarter' as const, currency: 'INR' as const, amount: 799 },
    { plan: 'basic' as const, interval: 'month' as const, currency: 'INR' as const, amount: 149 },
  ];
  assert.deepEqual(offeredPrices(catalogue, 'INR', 'basic'), [{ amount: 149, currency: 'INR', interval: 'month' }]);
  assert.deepEqual(offeredPrices(catalogue, 'INR'), [{ amount: 149, currency: 'INR', interval: 'month' }]); // the default is the one sold plan
  assert.equal(offeredPrices(catalogue, 'INR', 'pro').length, 2); // the retired tier can still be asked for, never shown
  const old = [{ interval: 'month' as const, currency: 'INR' as const, amount: 299 }];
  assert.deepEqual(offeredPrices(old, 'INR'), []);
  assert.equal(offeredPrices(undefined, 'INR')[0].amount, 149); // no catalogue (404): the pass's monthly price
});

test('credit copy: the API number replaces the plan default; what a credit buys', () => {
  assert.ok(planFeatures(planById('pro'), 1200).includes('1,200 AI credits a month'));
  assert.ok(planFeatures(planById('basic')).includes('400 AI credits a month'));
  assert.equal(creditBuys(), '1 job evaluation · 1 draft · 2 per tailored resume · 4 extension answers');
  assert.equal(creditBuys({ answer: 0.5, tailor: 3 }), '1 job evaluation · 1 draft · 3 per tailored resume · 2 extension answers');
});
