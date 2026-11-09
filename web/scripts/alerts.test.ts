import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newBadgeText, pushNotice, pushLocked } from '../src/lib/alerts.ts';

test('newBadgeText', () => {
  assert.equal(newBadgeText({ new_count: 0, new_count_capped: false }), null);
  assert.equal(newBadgeText({ new_count: 7, new_count_capped: false }), '7 new');
  assert.equal(newBadgeText({ new_count: 99, new_count_capped: true }), '99+ new');
});

test('pushNotice', () => {
  assert.equal(pushNotice({ push_enabled: true, push_reason: null }), null);
  assert.deepEqual(pushNotice({ push_enabled: false, push_reason: 'upgrade_required' }), { text: 'Instant alerts need CareerAgent Pro', to: '/pricing' });
  assert.equal(pushNotice({ push_enabled: false, push_reason: 'telegram_not_linked' })?.to, '/settings#notifications');
  assert.equal(pushNotice({ push_enabled: false, push_reason: null }), null);
  assert.equal(pushLocked({ push_reason: 'upgrade_required' }), true);
  assert.equal(pushLocked({ push_reason: 'telegram_not_linked' }), false);
});
