import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusAfterReply, latestReply, parseReplies } from '../src/lib/replies.ts';
import { parseJsonImport } from '../src/lib/trackerIo.ts';

test('statusAfterReply moves forward only', () => {
  assert.equal(statusAfterReply('APPLIED', 'INTERVIEW'), 'INTERVIEWING');
  assert.equal(statusAfterReply('SAVED', 'ASSESSMENT'), 'INTERVIEWING');
  assert.equal(statusAfterReply('INTERVIEWING', 'OFFER'), 'OFFER');
  assert.equal(statusAfterReply('APPLIED', 'REJECTION'), 'ARCHIVED');
  assert.equal(statusAfterReply('APPLIED', 'OTHER'), 'APPLIED');
  assert.equal(statusAfterReply('OFFER', 'INTERVIEW'), 'OFFER');
  assert.equal(statusAfterReply('ARCHIVED', 'OFFER'), 'ARCHIVED');
  assert.equal(statusAfterReply('ARCHIVED', 'INTERVIEW'), 'ARCHIVED');
});

test('latestReply picks newest date, later-logged on ties', () => {
  assert.equal(latestReply(undefined), undefined);
  const r = [
    { id: 'a', type: 'OTHER' as const, date: '2026-01-05' },
    { id: 'b', type: 'REJECTION' as const, date: '2026-01-09' },
    { id: 'c', type: 'OFFER' as const, date: '2026-01-09' },
  ];
  assert.equal(latestReply(r)?.id, 'c');
});

test('parseReplies drops malformed entries and tolerates absence', () => {
  assert.equal(parseReplies(undefined), undefined);
  assert.equal(parseReplies([{ id: 1 }, null, { id: 'x', type: 'BOGUS', date: '2026-01-01' }]), undefined);
  assert.deepEqual(parseReplies([{ id: 'x', type: 'OFFER', date: '2026-01-01', notes: 'yay' }]), [{ id: 'x', type: 'OFFER', date: '2026-01-01', notes: 'yay' }]);
});

test('JSON import keeps replies and stays compatible without them', () => {
  const out = parseJsonImport(JSON.stringify([
    { company: 'A', title: 'T', replies: [{ id: 'x', type: 'INTERVIEW', date: '2026-01-01' }] },
    { company: 'B', title: 'T' },
  ]));
  assert.equal(out?.[0].replies?.length, 1);
  assert.equal(out?.[1].replies, undefined);
});
