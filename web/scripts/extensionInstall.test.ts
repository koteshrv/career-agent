import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  APPLY_NUDGE_SNOOZE_KEY,
  APPLY_NUDGE_SNOOZE_MS,
  canInstallExtension,
  isApplyExtensionNudgeSnoozed,
  shouldShowApplyExtensionNudge,
  snoozeApplyExtensionNudge,
} from '../src/lib/extensionInstall.ts';

const CHROME_DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36';
const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';

test('only desktop Chromium can install the extension', () => {
  assert.equal(canInstallExtension(CHROME_DESKTOP_UA), true);
  assert.equal(canInstallExtension('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0'), true);
  assert.equal(canInstallExtension(ANDROID_UA), false);
  assert.equal(canInstallExtension('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/130.0 Mobile/15E148'), false);
  assert.equal(canInstallExtension(FIREFOX_UA), false);
  assert.equal(canInstallExtension('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'), false);
});

test('apply extension nudge snooze lasts 14 days and handles storage errors safely', () => {
  const store = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    },
    configurable: true,
  });

  try {
    const t0 = Date.parse('2026-11-01T12:00:00Z');
    assert.equal(isApplyExtensionNudgeSnoozed(t0), false);

    snoozeApplyExtensionNudge(t0);
    assert.equal(store.get(APPLY_NUDGE_SNOOZE_KEY), String(t0 + APPLY_NUDGE_SNOOZE_MS));
    assert.equal(isApplyExtensionNudgeSnoozed(t0), true);
    assert.equal(isApplyExtensionNudgeSnoozed(t0 + APPLY_NUDGE_SNOOZE_MS - 1), true);
    assert.equal(isApplyExtensionNudgeSnoozed(t0 + APPLY_NUDGE_SNOOZE_MS), false);

    store.set(APPLY_NUDGE_SNOOZE_KEY, 'not-a-number');
    assert.equal(isApplyExtensionNudgeSnoozed(t0), false);

    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: () => { throw new Error('blocked'); },
        setItem: () => { throw new Error('blocked'); },
      },
      configurable: true,
    });
    assert.doesNotThrow(() => snoozeApplyExtensionNudge(t0));
    assert.equal(isApplyExtensionNudgeSnoozed(t0), false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test('shouldShowApplyExtensionNudge requires signed-in desktop Chrome without extension and not snoozed', () => {
  const base = {
    clicked: true,
    signedIn: true,
    extensionInstalled: false as boolean | null,
    userAgent: CHROME_DESKTOP_UA,
    snoozed: false,
  };
  assert.equal(shouldShowApplyExtensionNudge(base), true);
  assert.equal(shouldShowApplyExtensionNudge({ ...base, clicked: false }), false);
  assert.equal(shouldShowApplyExtensionNudge({ ...base, signedIn: false }), false);
  assert.equal(shouldShowApplyExtensionNudge({ ...base, extensionInstalled: true }), false);
  assert.equal(shouldShowApplyExtensionNudge({ ...base, extensionInstalled: null }), false);
  assert.equal(shouldShowApplyExtensionNudge({ ...base, userAgent: ANDROID_UA }), false);
  assert.equal(shouldShowApplyExtensionNudge({ ...base, userAgent: FIREFOX_UA }), false);
  assert.equal(shouldShowApplyExtensionNudge({ ...base, snoozed: true }), false);
});

