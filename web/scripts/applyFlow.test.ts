import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkShouldAskApplied, recordApplyTap } from '../src/lib/applyPromptLogic.ts';

function withBrowserMocks(fn: () => void) {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const origLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const origSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string) => local.get(k) ?? null,
      setItem: (k: string, v: string) => { local.set(k, v); },
      removeItem: (k: string) => { local.delete(k); },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => { session.set(k, v); },
      removeItem: (k: string) => { session.delete(k); },
    },
    configurable: true,
  });
  try {
    fn();
  } finally {
    if (origLocal) Object.defineProperty(globalThis, 'localStorage', origLocal);
    if (origSession) Object.defineProperty(globalThis, 'sessionStorage', origSession);
  }
}

test('checkShouldAskApplied works across devices when signed in, once per job, and skips already applied', () => {
  withBrowserMocks(() => {
    recordApplyTap('job-1');
    assert.equal(checkShouldAskApplied('job-1', { signedIn: false, alreadyApplied: false }), false);
    assert.equal(checkShouldAskApplied('job-1', { signedIn: true, alreadyApplied: false }), true);
    assert.equal(checkShouldAskApplied('job-1', { signedIn: true, alreadyApplied: false }), false);

    recordApplyTap('job-2');
    assert.equal(checkShouldAskApplied('job-2', { signedIn: true, alreadyApplied: true }), false);
  });
});
