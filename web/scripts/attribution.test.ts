import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { recordFirstTouch, signupAttribution } from '../src/lib/attribution.ts';

function setup(href: string, referrer = '', stored: Record<string, string> = {}, dnt = '0') {
  const store = new Map<string, string>(Object.entries(stored));
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)) },
    configurable: true, writable: true,
  });
  Object.defineProperty(globalThis, 'navigator', { value: { doNotTrack: dnt }, configurable: true, writable: true });
  const u = new URL(href);
  Object.defineProperty(globalThis, 'window', { value: { location: u, doNotTrack: dnt }, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: { referrer }, configurable: true, writable: true });
  return store;
}
beforeEach(() => setup('https://careeragent.fyi/'));

test('first touch: utm wins, is kept across later visits, and rides with the visitor id', () => {
  setup('https://careeragent.fyi/jobs?utm_source=Reddit&utm_medium=post&utm_campaign=Launch', 'https://news.ycombinator.com/item?id=1');
  recordFirstTouch();
  const first = signupAttribution()!;
  assert.match(first.visitor_id!, /^[0-9a-f-]{36}$/);
  assert.deepEqual({ ...first, visitor_id: undefined }, { visitor_id: undefined, source: 'reddit', medium: 'post', campaign: 'launch', landing: '/jobs' });
  setup('https://careeragent.fyi/x', 'https://google.com/', { ca_first: localStorage.getItem('ca_first')!, ca_vid: first.visitor_id! });
  recordFirstTouch();
  assert.equal(signupAttribution()!.source, 'reddit');
});

test('referrer host only, never the full address; no referrer is direct', () => {
  setup('https://careeragent.fyi/', 'https://www.google.com/search?q=secret');
  recordFirstTouch();
  assert.equal(signupAttribution()!.source, 'google.com');
  setup('https://careeragent.fyi/');
  recordFirstTouch();
  assert.equal(signupAttribution()!.source, 'direct');
});

test('a browser that already had a visitor id before this shipped stays unknown, not direct', () => {
  setup('https://careeragent.fyi/', '', { ca_vid: '11111111-1111-4111-8111-111111111111' });
  recordFirstTouch();
  assert.deepEqual(signupAttribution(), { visitor_id: '11111111-1111-4111-8111-111111111111' });
});

test('Do Not Track: nothing kept, nothing sent', () => {
  const store = setup('https://careeragent.fyi/?utm_source=x', '', {}, '1');
  recordFirstTouch();
  assert.equal(store.size, 0);
  assert.equal(signupAttribution(), undefined);
});

test('a browser with a pre-existing visitor id captures UTM/referrer if arriving on a tagged link', () => {
  setup('https://careeragent.fyi/jobs?utm_source=reddit&utm_medium=post', '', { ca_vid: '11111111-1111-4111-8111-111111111111' });
  recordFirstTouch();
  assert.deepEqual(signupAttribution(), {
    visitor_id: '11111111-1111-4111-8111-111111111111',
    source: 'reddit',
    medium: 'post',
    landing: '/jobs',
  });
});

test('invite link landing without referrer attributes as invite rather than direct', () => {
  setup('https://careeragent.fyi/invite/7P0CLB5cpw');
  recordFirstTouch();
  assert.equal(signupAttribution()!.source, 'invite');
  assert.equal(signupAttribution()!.medium, 'link');
  assert.equal(signupAttribution()!.campaign, '7p0clb5cpw');
  assert.equal(signupAttribution()!.landing, '/invite/7P0CLB5cpw');
});
