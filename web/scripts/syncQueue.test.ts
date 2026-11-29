import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSyncQueue } from '../src/lib/syncQueue.ts';

const deferred = () => { let res!: () => void, rej!: (e: unknown) => void; const p = new Promise<void>((a, b) => { res = a; rej = b; }); return { p, res, rej }; };
const tick = () => new Promise((r) => setTimeout(r, 0));
const mk = (extra = {}) => { const timers: Array<() => void> = []; const q = createSyncQueue({ setTimer: (fn) => timers.push(fn), ...extra }); return { q, timers }; };

test('writes for one key run in order: an older PUT never lands after a newer one', async () => {
  const { q } = mk();
  const log: string[] = [];
  const first = deferred();
  q.enqueue('pipeline:a', async () => { await first.p; log.push('v1'); });
  q.enqueue('pipeline:a', async () => { log.push('v2'); });
  q.enqueue('pipeline:b', async () => { log.push('b'); });
  await tick();
  assert.deepEqual(log, ['b']); // another key is not held back
  first.res();
  await tick();
  assert.deepEqual(log, ['b', 'v1', 'v2']);
  assert.equal(q.state(), 'saved');
});

test('a failed write is kept, reported, retried by timer, and clears when it passes', async () => {
  const errors: string[] = [];
  const { q, timers } = mk({ onError: (k: string) => errors.push(k) });
  let ok = false, calls = 0;
  q.enqueue('details', async () => { calls++; if (!ok) throw new Error('offline'); });
  await tick();
  assert.equal(q.state(), 'failed');
  assert.ok(q.unsaved());
  assert.deepEqual(errors, ['details']);
  ok = true;
  timers.shift()!(); // backoff elapsed (or the online event: q.retry())
  await tick();
  assert.equal(calls, 2);
  assert.equal(q.state(), 'saved');
  assert.ok(!q.unsaved());
});

test('the next write retries other failed keys, and a newer write replaces a failed one for its key', async () => {
  const { q } = mk();
  let aOk = false;
  const ran: string[] = [];
  q.enqueue('pipeline:a', async () => { ran.push('a'); if (!aOk) throw new Error('x'); });
  q.enqueue('pipeline:c', async () => { throw new Error('y'); });
  await tick();
  aOk = true;
  q.enqueue('pipeline:c', async () => { ran.push('c2'); }); // supersedes c's failure
  q.enqueue('pipeline:z', async () => { ran.push('z'); });
  await tick();
  assert.deepEqual(ran.sort(), ['a', 'a', 'c2', 'z']);
  assert.equal(q.state(), 'saved');
});

test('an older failure does not outlive a newer queued write', async () => {
  const { q } = mk();
  const first = deferred();
  q.enqueue('k', () => first.p);
  q.enqueue('k', async () => {});
  first.rej(new Error('late'));
  await tick();
  assert.equal(q.state(), 'saved'); // nothing left to retry: the newer write carried the data
});

test('an error a retry cannot fix is dropped, so it never blocks refreshes', async () => {
  const { q } = mk({ retryable: () => false });
  q.enqueue('k', async () => { throw new Error('400'); });
  await tick();
  assert.equal(q.state(), 'saved');
  assert.ok(!q.unsaved());
});

test('unsaved() is true while writes are in flight or failed: a refresh must not overwrite local data', async () => {
  const { q } = mk();
  const d = deferred();
  assert.ok(!q.unsaved());
  q.enqueue('k', () => d.p);
  assert.ok(q.unsaved());
  assert.equal(q.state(), 'saving');
  d.rej(new Error('net'));
  await tick();
  assert.ok(q.unsaved()); // failed, waiting in the retry list
  q.clear(); // sign-out or another account
  assert.ok(!q.unsaved());
});
