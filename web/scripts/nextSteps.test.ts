import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleNextSteps } from '../src/lib/nextSteps.ts';

const base = { ready: true, hasTailored: false, canLinkTelegram: true, dismissed: [] as ('tailor' | 'telegram')[] };

test('both show on a ready ranked list', () => {
  assert.deepEqual(visibleNextSteps(base), { tailor: true, telegram: true });
});
test('nothing shows while ranking runs or the list is empty', () => {
  assert.deepEqual(visibleNextSteps({ ...base, ready: false }), { tailor: false, telegram: false });
});
test('a tailored draft hides only the tailor card', () => {
  assert.deepEqual(visibleNextSteps({ ...base, hasTailored: true }), { tailor: false, telegram: true });
});
test('no Telegram offer when the plan lacks it or it is linked', () => {
  assert.equal(visibleNextSteps({ ...base, canLinkTelegram: false }).telegram, false);
});
test('dismissals are per step', () => {
  assert.deepEqual(visibleNextSteps({ ...base, dismissed: ['tailor'] }), { tailor: false, telegram: true });
  assert.deepEqual(visibleNextSteps({ ...base, dismissed: ['telegram'] }), { tailor: true, telegram: false });
});
