import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRedis } = vi.hoisted(() => {
  class InMemoryRedis {
    private store = new Map<string, { val: string; expiresAt: number }>();
    public shouldThrow = false;
    public calls = { get: 0, set: 0, eval: 0 };

    async get(key: string): Promise<string | null> {
      this.calls.get++;
      if (this.shouldThrow) throw new Error('Redis connection error');
      const entry = this.store.get(key);
      if (!entry) return null;
      if (Date.now() > entry.expiresAt) {
        this.store.delete(key);
        return null;
      }
      return entry.val;
    }

    async set(key: string, val: string, ...args: any[]): Promise<'OK' | null> {
      this.calls.set++;
      if (this.shouldThrow) throw new Error('Redis connection error');
      let px = Infinity;
      let nx = false;
      for (let i = 0; i < args.length; i++) {
        const arg = String(args[i]).toUpperCase();
        if (arg === 'PX') {
          px = Number(args[i + 1]);
          i++;
        } else if (arg === 'NX') {
          nx = true;
        }
      }
      const existing = this.store.get(key);
      const isAlive = existing && Date.now() <= existing.expiresAt;
      if (nx && isAlive) {
        return null;
      }
      const expiresAt = Number.isFinite(px) ? Date.now() + px : Infinity;
      this.store.set(key, { val, expiresAt });
      return 'OK';
    }

    async eval(script: string, numKeys: number, key: string, arg: string): Promise<number> {
      this.calls.eval++;
      if (this.shouldThrow) throw new Error('Redis connection error');
      const entry = this.store.get(key);
      if (entry && entry.val === arg) {
        this.store.delete(key);
        return 1;
      }
      return 0;
    }

    clear() {
      this.store.clear();
      this.shouldThrow = false;
      this.calls = { get: 0, set: 0, eval: 0 };
    }

    rawGet(key: string) {
      return this.store.get(key);
    }

    rawSet(key: string, val: string, px = 60_000) {
      this.store.set(key, { val, expiresAt: Date.now() + px });
    }
  }

  return { mockRedis: new InMemoryRedis() };
});

vi.mock('../src/redis', () => ({
  redis: mockRedis,
  incrementCounter: vi.fn(),
  checkRateLimit: vi.fn(),
}));

import { resetWarm, warmCached, startKeepWarm } from '../src/warm';

const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

describe('warmCached with Redis L2', () => {
  beforeEach(() => {
    resetWarm();
    mockRedis.clear();
  });

  afterEach(() => {
    resetWarm();
    mockRedis.clear();
    vi.useRealTimers();
  });

  it('L1 hit: hot request serves from in-process Map and never touches Redis get', async () => {
    const loader = vi.fn(async () => ({ data: 'v1' }));
    const first = await warmCached('test:l1', 1000, loader);
    expect(first).toEqual({ data: 'v1' });
    expect(loader).toHaveBeenCalledTimes(1);

    const getCallsBefore = mockRedis.calls.get;
    const second = await warmCached('test:l1', 1000, loader);
    expect(second).toEqual({ data: 'v1' });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(mockRedis.calls.get).toBe(getCallsBefore); // Did not query Redis on L1 hit
  });

  it('L2 hit populating L1: reads from Redis on L1 miss and populates in-process Map', async () => {
    // Seed Redis as if another replica had written it
    const payload = JSON.stringify({
      v: { title: 'Engineer from Redis' },
      savedAt: Date.now(),
      ttlMs: 5000,
    });
    mockRedis.rawSet('warm:test:l2', payload, 15000);

    const loader = vi.fn(async () => ({ title: 'Fresh DB Load' }));
    const result = await warmCached('test:l2', 5000, loader);
    expect(result).toEqual({ title: 'Engineer from Redis' });
    expect(loader).not.toHaveBeenCalled();

    // Subsequent call hits L1 directly
    const getCalls = mockRedis.calls.get;
    const second = await warmCached('test:l2', 5000, loader);
    expect(second).toEqual({ title: 'Engineer from Redis' });
    expect(mockRedis.calls.get).toBe(getCalls);
    expect(loader).not.toHaveBeenCalled();
  });

  it('refresh writing both: updates in-process Map and writes to Redis L2', async () => {
    let count = 0;
    const loader = vi.fn(async () => ({ count: ++count }));

    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);

    const first = await warmCached('test:refresh', 1000, loader);
    expect(first).toEqual({ count: 1 });
    expect(mockRedis.rawGet('warm:test:refresh')).toBeDefined();

    // Advance time past TTL so entry is stale
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);

    const staleResult = await warmCached('test:refresh', 1000, loader);
    expect(staleResult).toEqual({ count: 1 }); // Stale copy served immediately

    await settle(50);
    expect(loader).toHaveBeenCalledTimes(2);

    // Verify L1 updated
    const freshResult = await warmCached('test:refresh', 1000, loader);
    expect(freshResult).toEqual({ count: 2 });

    // Verify Redis L2 updated
    const redisEntry = mockRedis.rawGet('warm:test:refresh');
    expect(redisEntry).toBeDefined();
    const parsed = JSON.parse(redisEntry!.val);
    expect(parsed.v).toEqual({ count: 2 });
  });

  it('lock contention: second caller serves stale and does not run the loader', async () => {
    let loadCount = 0;
    const loader = vi.fn(async () => ({ step: ++loadCount }));

    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);

    const initial = await warmCached('test:lock', 1000, loader);
    expect(initial).toEqual({ step: 1 });
    expect(loadCount).toBe(1);

    // Simulate replica A taking the distributed lock
    mockRedis.rawSet('warm:lock:test:lock', 'replica-a-lock-token', 60000);

    // Time advances past TTL
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);

    // Replica B detects stale entry and triggers background refresh
    const served = await warmCached('test:lock', 1000, loader);
    expect(served).toEqual({ step: 1 }); // Serves stale copy

    await settle(50);

    // Because replica A held the lock, replica B backed off and did NOT run loader
    expect(loadCount).toBe(1);
    expect(loader).toHaveBeenCalledTimes(1);

    // Release replica A lock
    await mockRedis.eval('', 1, 'warm:lock:test:lock', 'replica-a-lock-token');

    // Wait and advance past backoff
    vi.spyOn(Date, 'now').mockReturnValue(now + 20000);

    await warmCached('test:lock', 1000, loader);
    await settle(50);

    // Now lock was available, loader ran
    expect(loadCount).toBe(2);
  });

  it('Redis throwing: falls back to in-process behavior without throwing error', async () => {
    mockRedis.shouldThrow = true;
    const loader = vi.fn(async () => 'safe-data');

    // Should not throw despite Redis throwing
    const res = await warmCached('test:redis-down', 1000, loader);
    expect(res).toBe('safe-data');
    expect(loader).toHaveBeenCalledTimes(1);

    // Second call serves from L1
    const res2 = await warmCached('test:redis-down', 1000, loader);
    expect(res2).toBe('safe-data');
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('oversize skip: skips Redis write above ~5 MB and serves from L1', async () => {
    // 5.2 MB payload
    const bigString = 'x'.repeat(Math.floor(5.2 * 1024 * 1024));
    const loader = vi.fn(async () => ({ big: bigString }));

    const result = await warmCached('test:oversize', 1000, loader);
    expect(result.big.length).toBe(bigString.length);

    // Redis entry was skipped due to size guard
    expect(mockRedis.rawGet('warm:test:oversize')).toBeUndefined();

    // Subsequent call still served from L1
    const second = await warmCached('test:oversize', 1000, loader);
    expect(second.big.length).toBe(bigString.length);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('survives Map serialization and deserialization across Redis', async () => {
    const loader = vi.fn(async () => new Map<string, number>([['US', 42], ['IN', 99]]));
    const first = await warmCached('test:map', 1000, loader);
    expect(first.get('US')).toBe(42);
    expect(first.get('IN')).toBe(99);

    // Clear L1 to force Redis L2 read
    resetWarm();

    const fromL2 = await warmCached('test:map', 1000, loader);
    expect(fromL2 instanceof Map).toBe(true);
    expect(fromL2.get('US')).toBe(42);
    expect(fromL2.get('IN')).toBe(99);
    expect(loader).toHaveBeenCalledTimes(1); // Loader was not called again
  });

  it('bootWarm: loads from Redis first without running heavy query when Redis copy is fresh', async () => {
    // Seed Redis with fresh boot values (e.g. replica 1 already running)
    const now = Date.now();
    mockRedis.rawSet('warm:default::visible', JSON.stringify({
      v: [{ id: 'job-1', title: 'Cached Job' }],
      savedAt: now - 5000, // 5s old, fresh under 60s TTL
      ttlMs: 60000,
    }), 180000);

    const dbQuery = vi.fn(async () => [{ id: 'job-2', title: 'Heavy DB Job' }]);

    // Simulated bootWarm caller on replica 2 boot:
    const feed = () => warmCached('default::visible', 60000, dbQuery);
    const result = await feed();

    expect(result).toEqual([{ id: 'job-1', title: 'Cached Job' }]);
    expect(dbQuery).not.toHaveBeenCalled(); // Heavy DB query avoided cold!
  });

  it('bootWarm: serves stale Redis copy instantly on boot and refreshes when older than TTL', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);

    // Seed Redis with copy older than TTL (70s old, TTL is 60s, Redis TTL is 180s)
    mockRedis.rawSet('warm:default::visible', JSON.stringify({
      v: [{ id: 'job-old', title: 'Stale Boot Job' }],
      savedAt: now - 70000,
      ttlMs: 60000,
    }), 180000);

    const dbQuery = vi.fn(async () => [{ id: 'job-new', title: 'Refreshed Job' }]);

    const feed = () => warmCached('default::visible', 60000, dbQuery);
    const result = await feed();

    // Serves traffic instantly with stale copy
    expect(result).toEqual([{ id: 'job-old', title: 'Stale Boot Job' }]);

    // Background refresh triggered because it was older than TTL
    await settle(50);
    expect(dbQuery).toHaveBeenCalledTimes(1);

    // Subsequent read sees fresh job
    const fresh = await feed();
    expect(fresh).toEqual([{ id: 'job-new', title: 'Refreshed Job' }]);
  });
});
