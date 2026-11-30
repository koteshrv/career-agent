import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followUpIcs, icsEscape, icsFold } from '../src/lib/ics.ts';
import { dueTodayCount } from '../src/lib/followups.ts';
import { hasDigest } from '../src/lib/saas/plans.ts';

const app = (over = {}) => ({ id: 'a1', company: 'Acme, Inc', title: 'SDE; II', url: 'https://x.io/j', status: 'APPLIED', appliedDate: '2026-10-01T00:00:00Z', followUpDate: '2026-10-20T12:00:00', ...over }) as never;

test('text is escaped', () => {
  assert.equal(icsEscape('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
});

test('long lines fold at 75 octets without splitting a character', () => {
  const folded = icsFold('X:' + 'é'.repeat(100));
  for (const l of folded.split('\r\n')) assert.ok(new TextEncoder().encode(l).length <= 75);
  assert.equal(folded.replace(/\r\n /g, ''), 'X:' + 'é'.repeat(100));
  assert.equal(icsFold('short'), 'short');
});

test('the event is an all-day VEVENT on the follow-up day with CRLF endings', () => {
  const ics = followUpIcs(app(), new Date('2026-10-10T08:30:00Z'));
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.match(ics, /DTSTART;VALUE=DATE:20261020\r\n/);
  assert.match(ics, /DTEND;VALUE=DATE:20261021\r\n/);
  assert.match(ics, /DTSTAMP:20261010T083000Z\r\n/);
  assert.match(ics, /SUMMARY:Follow up: SDE\\; II at Acme\\, Inc\r\n/);
  assert.match(ics, /UID:followup-a1@careeragent\.fyi/);
  assert.ok(!/[^\r]\n/.test(ics));
});

test('month end rolls DTEND into the next month', () => {
  assert.match(followUpIcs(app({ followUpDate: '2026-10-31T12:00:00' })), /DTEND;VALUE=DATE:20261101/);
});

test('due-today count only covers open applications', () => {
  const now = new Date('2026-10-20T12:00:00').getTime();
  assert.equal(dueTodayCount([app(), app({ status: 'OFFER' }), app({ followedUp: true }), app({ followUpDate: '2026-10-25T12:00:00' })], now), 1);
});

test('the digest toggle is for paid plans only', () => {
  assert.equal(hasDigest({ subscription: { plan: 'free' } } as never), false);
  assert.equal(hasDigest(null), false);
  assert.equal(hasDigest({ subscription: { plan: 'plus' } } as never), true);
  assert.equal(hasDigest({ subscription: { plan: 'pro' } } as never), true);
});
