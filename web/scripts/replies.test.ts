import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  statusAfterReply,
  latestReply,
  parseReplies,
  sortRepliesNewestFirst,
  updateReplyEntry,
  deleteReplyEntry,
  replyChipTone,
} from '../src/lib/replies.ts';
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

test('sortRepliesNewestFirst sorts by date descending and later-logged first on ties', () => {
  assert.deepEqual(sortRepliesNewestFirst(undefined), []);
  assert.deepEqual(sortRepliesNewestFirst([]), []);
  const replies = [
    { id: '1', type: 'OTHER' as const, date: '2026-01-01', notes: 'First' },
    { id: '2', type: 'INTERVIEW' as const, date: '2026-01-08', notes: 'Second' },
    { id: '3', type: 'ASSESSMENT' as const, date: '2026-01-08', notes: 'Third' },
    { id: '4', type: 'OFFER' as const, date: '2026-01-10', notes: 'Fourth' },
  ];
  const sorted = sortRepliesNewestFirst(replies);
  assert.deepEqual(sorted.map((s) => s.id), ['4', '3', '2', '1']);
});

test('deleteReplyEntry removes entry by id and cleans up', () => {
  assert.equal(deleteReplyEntry(undefined, 'x'), undefined);
  assert.equal(deleteReplyEntry([], 'x'), undefined);
  const replies = [
    { id: '1', type: 'INTERVIEW' as const, date: '2026-01-01' },
    { id: '2', type: 'OFFER' as const, date: '2026-01-05' },
  ];
  const afterDelete = deleteReplyEntry(replies, '1');
  assert.deepEqual(afterDelete, [{ id: '2', type: 'OFFER', date: '2026-01-05' }]);

  // Deleting the last remaining item yields undefined
  const afterDeleteAll = deleteReplyEntry(afterDelete, '2');
  assert.equal(afterDeleteAll, undefined);
});

test('updateReplyEntry updates type, date, or notes and cleans whitespace', () => {
  assert.equal(updateReplyEntry(undefined, 'x', { notes: 'hello' }), undefined);
  const replies = [
    { id: '1', type: 'OTHER' as const, date: '2026-01-01', notes: 'Old note' },
    { id: '2', type: 'INTERVIEW' as const, date: '2026-01-05' },
  ];

  const updated = updateReplyEntry(replies, '1', {
    type: 'INTERVIEW',
    notes: '  Updated note  ',
  });
  assert.deepEqual(updated?.[0], {
    id: '1',
    type: 'INTERVIEW',
    date: '2026-01-01',
    notes: 'Updated note',
  });
  assert.equal(updated?.[1].id, '2');

  // Clearing notes removes the key
  const cleared = updateReplyEntry(replies, '1', { notes: '   ' });
  assert.equal(cleared?.[0].notes, undefined);
});

test('replyChipTone provides consistent tones', () => {
  assert.equal(replyChipTone('INTERVIEW'), 'accent');
  assert.equal(replyChipTone('OFFER'), 'good');
  assert.equal(replyChipTone('ASSESSMENT'), 'warn');
  assert.equal(replyChipTone('REJECTION'), 'neutral');
  assert.equal(replyChipTone('OTHER'), 'neutral');
});

test('parseReplies drops malformed entries and tolerates absence', () => {
  assert.equal(parseReplies(undefined), undefined);
  assert.equal(parseReplies([{ id: 1 }, null, { id: 'x', type: 'BOGUS', date: '2026-01-01' }]), undefined);
  assert.deepEqual(parseReplies([{ id: 'x', type: 'OFFER', date: '2026-01-01', notes: 'yay' }]), [{ id: 'x', type: 'OFFER', date: '2026-01-01', notes: 'yay' }]);
});

test('JSON import keeps replies and stays compatible without them', () => {
  const out = parseJsonImport(JSON.stringify([
    { company: 'A', title: 'T', replies: [{ id: 'x', type: 'INTERVIEW', date: '2026-01-01', notes: 'Great chat' }] },
    { company: 'B', title: 'T' },
  ]));
  assert.equal(out?.[0].replies?.length, 1);
  assert.equal(out?.[0].replies?.[0].notes, 'Great chat');
  assert.equal(out?.[1].replies, undefined);
});

