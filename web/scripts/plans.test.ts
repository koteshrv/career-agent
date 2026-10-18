import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPrice, gstOn, quarterlySaving, withGst } from '../src/lib/saas/plans.ts';

test('GST is 18% on top of the base price, to the paise', () => {
  assert.equal(gstOn(299), 53.82);
  assert.equal(withGst(299), 352.82);
  assert.equal(gstOn(799), 143.82);
  assert.equal(withGst(799), 942.82);
  assert.equal(formatPrice({ amount: withGst(299), currency: 'INR', interval: 'month' }), '₹352.82');
  assert.equal(formatPrice({ amount: 799, currency: 'INR', interval: 'quarter' }), '₹799');
});

test('the 3-month saving is on base prices', () => {
  assert.equal(quarterlySaving([{ amount: 299, currency: 'INR', interval: 'month' }, { amount: 799, currency: 'INR', interval: 'quarter' }]), 11);
});
