import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getVisitorId, isDoNotTrack } from '../src/lib/visitor.ts';

function createMockStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => { store.set(key, String(val)); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
    get length() { return store.size; },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
  };
}

beforeEach(() => {
  // Reset navigator and window
  Object.defineProperty(globalThis, 'navigator', {
    value: { doNotTrack: '0' },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: { doNotTrack: '0' },
    configurable: true,
    writable: true,
  });
  // Default clean mock storage
  Object.defineProperty(globalThis, 'localStorage', {
    value: createMockStorage(),
    configurable: true,
    writable: true,
  });
});

test('creates and reuses an id in localStorage under key ca_vid', () => {
  const first = getVisitorId();
  assert.ok(first, 'Visitor ID should be non-null');
  assert.match(
    first,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'Visitor ID should be a valid UUID'
  );

  // Check stored in localStorage key 'ca_vid'
  assert.equal(globalThis.localStorage.getItem('ca_vid'), first);

  // Second call must return the exact same ID
  const second = getVisitorId();
  assert.equal(second, first, 'Subsequent calls should return the same cached visitor ID');
});

test('returns null when storage throws on getItem or setItem', () => {
  // 1. Storage throws on getItem (e.g. private browsing or blocked storage)
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: () => { throw new Error('SecurityError: Access is denied for this document'); },
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
    },
    configurable: true,
    writable: true,
  });

  assert.equal(getVisitorId(), null, 'Should return null when localStorage.getItem throws');

  // 2. Storage throws on setItem (e.g. quota exceeded)
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => {},
      clear: () => {},
    },
    configurable: true,
    writable: true,
  });

  assert.equal(getVisitorId(), null, 'Should return null when localStorage.setItem throws');
});

test('returns null under Do Not Track (navigator.doNotTrack === "1")', () => {
  Object.defineProperty(globalThis, 'navigator', {
    value: { doNotTrack: '1' },
    configurable: true,
    writable: true,
  });

  assert.equal(isDoNotTrack(), true);
  assert.equal(getVisitorId(), null);
  assert.equal(globalThis.localStorage.getItem('ca_vid'), null, 'Should not write to storage under DNT');
});

test('returns null under Do Not Track (window.doNotTrack === "1")', () => {
  Object.defineProperty(globalThis, 'navigator', {
    value: { doNotTrack: '0' },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: { doNotTrack: '1' },
    configurable: true,
    writable: true,
  });

  assert.equal(isDoNotTrack(), true);
  assert.equal(getVisitorId(), null);
});

test('returns null under Do Not Track (navigator.msDoNotTrack === "1")', () => {
  Object.defineProperty(globalThis, 'navigator', {
    value: { msDoNotTrack: '1', doNotTrack: '0' },
    configurable: true,
    writable: true,
  });

  assert.equal(isDoNotTrack(), true);
  assert.equal(getVisitorId(), null);
});

test('returns null when localStorage is undefined', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: undefined,
    configurable: true,
    writable: true,
  });

  assert.equal(getVisitorId(), null);
});
