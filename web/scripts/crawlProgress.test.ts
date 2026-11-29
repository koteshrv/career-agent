import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardLine, boardsCell, boardsPercent, duration, phaseText, quietFor, runErrors } from '../src/lib/crawlProgress.ts';

const NOW = Date.parse('2026-11-28T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

test('phase text, and a percent only when the total is known', () => {
  assert.equal(phaseText('fetching_descriptions'), 'Fetching job descriptions');
  assert.equal(phaseText('queued'), 'Waiting for the crawler to pick this up');
  assert.equal(phaseText(undefined), 'Crawling');
  assert.equal(boardsPercent({ boards_done: 1, boards_total: 3 }), 33);
  assert.equal(boardsPercent({ boards_done: 5, boards_total: 3 }), 100);
  assert.equal(boardsPercent({ boards_done: 0, boards_total: null }), null);
  assert.equal(boardsPercent(null), null);
});

test('durations and board lines', () => {
  assert.equal(duration(42_400), '42s');
  assert.equal(duration(185_000), '3m 05s');
  assert.equal(duration(3_720_000), '1h 02m');
  const base = { company: 'Acme', provider: 'greenhouse', since: ago(80_000), pages_done: null, pages_total: null } as const;
  assert.equal(boardLine({ ...base, phase: 'fetching_listings', jobs: null }, NOW), 'listing · 1m 20s');
  assert.equal(boardLine({ ...base, phase: 'fetching_listings', jobs: 2930 }, NOW, (n) => n.toLocaleString('en-US')), 'listing · 2,930 jobs · 1m 20s');
  assert.equal(boardLine({ ...base, phase: 'fetching_descriptions', jobs: 2930, pages_done: 12, pages_total: 300 }, NOW), 'descriptions 12 of 300 · 1m 20s');
  assert.equal(boardLine({ ...base, phase: 'saving', jobs: 5, since: null }, NOW), 'saving · 5 jobs');
});

test('run errors read as board name + reason, whatever shape they were stored in', () => {
  assert.deepEqual(runErrors([{ board: 'acme', company: 'Acme Robotics', error: 'HTTP 404' }, { board: 'x', error: 'timeout' }, { error: 'no boards selected' }, 'acme.example: HTTP 429', 'boom', null]), [
    { name: 'Acme Robotics', reason: 'HTTP 404' }, { name: 'x', reason: 'timeout' }, { name: 'Run', reason: 'no boards selected' },
    { name: 'acme.example', reason: 'HTTP 429' }, { name: 'Run', reason: 'boom' }, { name: 'Run', reason: 'Unknown error' },
  ]);
  assert.deepEqual(runErrors(undefined), []);
  assert.equal(boardsCell(14, [{ company: 'A', error: 'x' }, { company: 'B', error: 'y' }]), '12 of 14');
  assert.equal(boardsCell(3, []), '3');
  assert.equal(boardsCell(0, [{ error: 'no boards selected' }]), '0');
});

test('quiet time since the last update', () => {
  assert.equal(quietFor({ updated_at: ago(45_000) } as never, NOW), 45_000);
  assert.equal(quietFor(null, NOW), 0);
});
