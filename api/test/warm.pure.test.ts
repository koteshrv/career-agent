import { afterEach, describe, expect, it, vi } from 'vitest';

import { inBackground, resetWarm, sweep, warmCached } from '../src/warm';

// No shared copy and the lock always free: the in-process behaviour only, even where CI has a real Redis running.
vi.mock('../src/redis', () => ({ redis: { on: vi.fn(), status: 'ready', get: vi.fn(async () => null), set: vi.fn(async () => 'OK'), del: vi.fn(async () => 1), eval: vi.fn(async () => 1) } }));

const settle = () => new Promise((r) => setTimeout(r, 5));

describe('warmCached', () => {
  afterEach(() => { resetWarm(); vi.useRealTimers(); });

  it('shares the first load, then serves the old value at once while one refresh runs', async () => {
    let n = 0;
    let release: () => void = () => {};
    const load = vi.fn(async () => { n++; if (n > 1) await new Promise<void>((r) => { release = r; }); return n; });
    const [a, b] = await Promise.all([warmCached('k', 1000, load), warmCached('k', 1000, load)]);
    expect([a, b, load.mock.calls.length]).toEqual([1, 1, 1]);

    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000); // past any jittered refresh time
    expect(await warmCached('k', 1000, load)).toBe(1); // stale, not waited for
    expect(await warmCached('k', 1000, load)).toBe(1);
    await settle();
    expect(load).toHaveBeenCalledTimes(2); // single-flight
    release();
    await settle();
    expect(await warmCached('k', 1000, load)).toBe(2);
  });

  it('does not keep a failed first load, and keeps serving the old value when a refresh fails', async () => {
    const boom = vi.fn(async () => { throw new Error('x'); });
    await expect(warmCached('a', 1000, boom)).rejects.toThrow('x');
    expect(await warmCached('a', 1000, async () => 7)).toBe(7);

    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);
    expect(await warmCached('a', 1000, boom)).toBe(7);
    await settle();
    expect(await warmCached('a', 1000, boom)).toBe(7);
  });

  it('runs background jobs one at a time and does not queue a key twice', async () => {
    let running = 0, peak = 0, runs = 0;
    const job = async () => { running++; runs++; peak = Math.max(peak, running); await settle(); running--; };
    inBackground('x', job); inBackground('x', job); inBackground('y', job); inBackground('z', job);
    await new Promise((r) => setTimeout(r, 60));
    expect([peak, runs]).toEqual([1, 3]);
  });

  it('sweep refreshes pinned and recently read lists, leaves idle ones, and forgets old ones', async () => {
    const pinned = vi.fn(async () => 1), active = vi.fn(async () => 1), idle = vi.fn(async () => 1), old = vi.fn(async () => 1);
    const t0 = Date.now();
    await warmCached('pinned', 1000, pinned, true);
    await warmCached('idle', 1000, idle);
    await warmCached('old', 1000, old);
    sweep(t0 + 7 * 3600_000); // both unpinned ones unread for 7 h: dropped
    await vi.waitFor(() => expect([pinned.mock.calls.length, idle.mock.calls.length]).toEqual([2, 1])); // the refresh runs in the background
    await warmCached('idle', 1000, idle);
    expect(idle).toHaveBeenCalledTimes(2); // a miss again

    await warmCached('active', 1000, active);
    sweep(Date.now() + 2000);
    await vi.waitFor(() => expect(active).toHaveBeenCalledTimes(2));
    sweep(Date.now() + 3600_000); // due, but unread for an hour
    await settle();
    expect(active).toHaveBeenCalledTimes(2);
  });
});
