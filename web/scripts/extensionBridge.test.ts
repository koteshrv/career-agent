import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsRenewal, RENEW_WITHIN_MS, setHostedTokenRequest, sendHostedToken, clearHostedToken, getHostedState } from '../src/lib/extensionBridge.ts';

const now = Date.parse('2026-10-18T10:00:00Z');
const at = (ms: number) => new Date(now + ms).toISOString();

test('connects an extension with no live token, and renews one ending within 24 h', () => {
  assert.equal(needsRenewal({ mode: 'hosted', expiresAt: null }, now), true);
  assert.equal(needsRenewal({ mode: 'hosted', expiresAt: at(RENEW_WITHIN_MS - 60_000) }, now), true);
  assert.equal(needsRenewal({ mode: 'hosted', expiresAt: at(-1000) }, now), true);
  assert.equal(needsRenewal({ mode: 'hosted', expiresAt: 'garbage' }, now), true);
  assert.equal(needsRenewal({ mode: 'hosted', expiresAt: at(RENEW_WITHIN_MS + 60_000) }, now), false);
  assert.equal(needsRenewal({ mode: 'selfhost', expiresAt: null }, now), false);
  assert.equal(needsRenewal({ mode: 'none', expiresAt: null }, now), true, 'a fresh install connects itself');
  assert.equal(needsRenewal({ mode: 'none', expiresAt: null, manual: true }, now), false, 'signed out inside the extension: left alone');
  assert.equal(needsRenewal(null, now), false);
});

test('set_hosted_token carries token, expiresAt and email only when known', () => {
  const t = { token: 'cae_abc', expiresAt: at(7 * 86_400_000) };
  assert.deepEqual(setHostedTokenRequest(t, 'a@b.co'), { action: 'set_hosted_token', payload: { token: 'cae_abc', expiresAt: t.expiresAt, email: 'a@b.co' } });
  assert.deepEqual(setHostedTokenRequest(t), { action: 'set_hosted_token', payload: { token: 'cae_abc', expiresAt: t.expiresAt } });
});

test('bridge calls go to the extension id with the contract shapes', async () => {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => 'extid' }, configurable: true });
  const sent: Array<[string, unknown]> = [];
  let reply: unknown = { data: { saved: true } };
  (globalThis as { chrome?: unknown }).chrome = { runtime: { sendMessage: (id: string, msg: unknown, cb: (r: unknown) => void) => { sent.push([id, msg]); cb(reply); } } };

  assert.equal(await sendHostedToken({ token: 'cae_x', expiresAt: at(1) }), true);
  reply = { data: { saved: false } };
  assert.equal(await sendHostedToken({ token: 'cae_x', expiresAt: at(1) }), false);
  await clearHostedToken();
  assert.deepEqual(sent.at(-1), ['extid', { action: 'clear_hosted_token' }]);

  reply = { data: { status: 'ok', hosted: { mode: 'hosted', expiresAt: null } } };
  assert.deepEqual(await getHostedState(), { mode: 'hosted', expiresAt: null });
  reply = { data: { status: 'ok' } }; // an extension older than set_hosted_token
  assert.deepEqual(await getHostedState(), { mode: 'none', expiresAt: null });
  reply = undefined; // not installed
  assert.equal(await getHostedState(), null);
  await clearHostedToken(); // swallowed
  delete (globalThis as { chrome?: unknown }).chrome;
});
