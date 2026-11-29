import type { FastifyBaseLogger } from 'fastify';
import { redis } from './redis';
import { mark } from './timing';

/**
 * Lists that are slow to compute and fine to be slightly old (the default feed, companies, countries, sitemap shards).
 * A reader never waits once a value exists: past its refresh time it gets the old value while a background job replaces
 * it. A sweep (startKeepWarm, production only) also refreshes what readers are using before they ask, so an idle spell
 * does not leave them a stale list either.
 *
 * Background work runs strictly one job at a time, so on a small server it holds at most one pool connection however many
 * lists come due together, and a slow refresh delays the next one rather than stacking on it.
 *
 * L1 in-process Map for instant sub-millisecond hot reads; shared L2 Redis for cross-replica sharing,
 * restart recovery, and distributed single-flight locks.
 */
const MAX_ENTRIES = 200; // keys come from query strings: bounded, least recently read goes first
const ACTIVE_MS = 15 * 60_000; // the sweep keeps a list warm this long after its last read
const DROP_MS = 6 * 3600_000; // unread this long: gone, so a one-off key never serves a days-old list
const SWEEP_MS = 30_000;

export const REDIS_KEY_PREFIX = 'warm:';
export const REDIS_LOCK_PREFIX = 'warm:lock:';
export const REDIS_TTL_MULTIPLIER = 3;
export const LOCK_TTL_MS = 60_000;
export const REDIS_TIMEOUT_MS = 500;
export const MAX_REDIS_BYTES = 5 * 1024 * 1024; // ~5 MB size guard

interface Entry<T> { load: () => Promise<T>; ttlMs: number; value: Promise<T>; refreshAfter: number; readAt: number; pinned: boolean }
const entries = new Map<string, Entry<any>>();
const queued = new Set<string>();
let tail: Promise<unknown> = Promise.resolve();
let log: FastifyBaseLogger | null = null;
const warnedOversizeKeys = new Set<string>();

const UNLOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

async function withTimeout<T>(promise: Promise<T>, ms = REDIS_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Redis timeout after ${ms}ms`)), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function safeSerialize<T>(data: { v: T; savedAt: number; ttlMs: number }, key: string): string | null {
  try {
    const json = JSON.stringify(data, function (k, val) {
      const raw = this[k];
      if (raw instanceof Map) {
        return { __t: 'Map', entries: Array.from(raw.entries()) };
      }
      if (typeof raw === 'bigint') {
        return { __t: 'BigInt', value: raw.toString() };
      }
      return val;
    });

    if (Buffer.byteLength(json, 'utf8') > MAX_REDIS_BYTES) {
      if (!warnedOversizeKeys.has(key)) {
        warnedOversizeKeys.add(key);
        log?.warn({ key, bytes: Buffer.byteLength(json, 'utf8') }, 'warmCached value exceeds 5 MB; skipping Redis write');
      }
      return null;
    }
    return json;
  } catch (err) {
    log?.warn({ err, key }, 'Failed to serialize warmCached value for Redis');
    return null;
  }
}

function safeDeserialize<T>(raw: string): { v: T; savedAt: number; ttlMs: number } | null {
  try {
    return JSON.parse(raw, (_k, val) => {
      if (val && typeof val === 'object') {
        if (val.__t === 'Map' && Array.isArray(val.entries)) {
          return new Map(val.entries);
        }
        if (val.__t === 'BigInt' && typeof val.value === 'string') {
          return BigInt(val.value);
        }
      }
      return val;
    });
  } catch {
    return null;
  }
}

async function readFromRedis<T>(key: string): Promise<{ v: T; savedAt: number; ttlMs: number } | null> {
  try {
    const raw = await withTimeout(redis.get(`${REDIS_KEY_PREFIX}${key}`), REDIS_TIMEOUT_MS);
    if (!raw) return null;
    const data = safeDeserialize<T>(raw);
    if (!data) return null;
    if (Date.now() - data.savedAt >= Math.round(data.ttlMs * REDIS_TTL_MULTIPLIER)) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function writeToRedis<T>(key: string, value: T, ttlMs: number): Promise<void> {
  try {
    const payload = safeSerialize({ v: value, savedAt: Date.now(), ttlMs }, key);
    if (!payload) return;
    const redisTtlMs = Math.round(ttlMs * REDIS_TTL_MULTIPLIER);
    await withTimeout(redis.set(`${REDIS_KEY_PREFIX}${key}`, payload, 'PX', redisTtlMs), REDIS_TIMEOUT_MS);
  } catch (err) {
    log?.warn({ err, key }, 'Failed to write warmCached value to Redis');
  }
}

async function acquireLock(key: string, ownerToken: string): Promise<boolean> {
  try {
    const res = await withTimeout(
      redis.set(`${REDIS_LOCK_PREFIX}${key}`, ownerToken, 'PX', LOCK_TTL_MS, 'NX'),
      REDIS_TIMEOUT_MS
    );
    return res === 'OK';
  } catch {
    // If Redis is down, fall back to refreshing locally
    return true;
  }
}

async function releaseLock(key: string, ownerToken: string): Promise<void> {
  try {
    await withTimeout(
      redis.eval(UNLOCK_SCRIPT, 1, `${REDIS_LOCK_PREFIX}${key}`, ownerToken),
      REDIS_TIMEOUT_MS
    );
  } catch {
    // Ignore unlock failure
  }
}

/** Queues `run` behind any other background job; a key already queued or running is not queued again. Failures are logged, never thrown. */
export function inBackground(key: string, run: () => Promise<unknown>): void {
  if (queued.has(key)) return;
  queued.add(key);
  tail = tail.then(run).catch((err) => log?.warn({ err, key }, 'Background refresh failed')).finally(() => queued.delete(key));
}

/** Refresh at 80-100% of the TTL, so lists loaded together do not all come due together. */
const jittered = (ttlMs: number) => Date.now() + ttlMs * (0.8 + Math.random() * 0.2);

const jitteredRemaining = (savedAt: number, ttlMs: number) => {
  const age = Math.max(0, Date.now() - savedAt);
  const remaining = Math.max(0, ttlMs - age);
  return Date.now() + remaining * (0.8 + Math.random() * 0.2);
};

function refresh(key: string, e: Entry<any>): void {
  inBackground(`warm:${key}`, async () => {
    // 1. Check if Redis already has a fresh value updated by another replica
    const fromRedis = await readFromRedis<any>(key);
    if (fromRedis !== null && (Date.now() - fromRedis.savedAt) < e.ttlMs * 0.8) {
      e.value = Promise.resolve(fromRedis.v);
      e.refreshAfter = jitteredRemaining(fromRedis.savedAt, e.ttlMs);
      return;
    }

    // 2. Single-flight across replicas: take short Redis lock
    const ownerToken = Math.random().toString(36).slice(2) + '-' + Date.now();
    const locked = await acquireLock(key, ownerToken);
    if (!locked) {
      // Another replica is refreshing; keep serving stale copy and back off
      e.refreshAfter = Date.now() + Math.min(e.ttlMs / 4, 15_000);
      return;
    }

    // 3. Held lock or fell back: load from DB and update both L1 and Redis
    try {
      const value = await e.load();
      e.value = Promise.resolve(value);
      e.refreshAfter = jittered(e.ttlMs);
      await writeToRedis(key, value, e.ttlMs);
    } catch (err) {
      e.refreshAfter = Date.now() + e.ttlMs / 4; // keep serving old list; try again sooner than full TTL
      throw err;
    } finally {
      await releaseLock(key, ownerToken);
    }
  });
}

/**
 * `load()`'s value for `key`: concurrent first readers share one load (a failed one is not kept), and from then on see
 * the current value at once. `pinned`: the sweep keeps it warm even with no readers.
 */
export function warmCached<T>(key: string, ttlMs: number, load: () => Promise<T>, pinned = false): Promise<T> {
  const hit = entries.get(key) as Entry<T> | undefined;
  const now = Date.now();
  if (hit) {
    hit.readAt = now;
    const stale = now >= hit.refreshAfter;
    if (stale) refresh(key, hit);
    mark('cache', stale ? 'stale' : 'hit');
    return hit.value;
  }
  mark('cache', 'miss');
  if (entries.size >= MAX_ENTRIES) {
    const [oldest] = [...entries].filter(([, e]) => !e.pinned).sort((a, b) => a[1].readAt - b[1].readAt)[0] ?? [];
    if (oldest) entries.delete(oldest);
  }

  const e: Entry<T> = {
    load,
    ttlMs,
    value: Promise.resolve(null as unknown as T),
    refreshAfter: jittered(ttlMs),
    readAt: now,
    pinned,
  };

  const valuePromise = (async () => {
    // Check Redis L2 on L1 miss
    const cached = await readFromRedis<T>(key);
    if (cached !== null) {
      const isStale = (Date.now() - cached.savedAt) >= ttlMs;
      e.refreshAfter = isStale ? Date.now() : jitteredRemaining(cached.savedAt, ttlMs);
      if (isStale) {
        refresh(key, e);
      }
      return cached.v;
    }
    const fresh = await load();
    e.refreshAfter = jittered(ttlMs);
    writeToRedis(key, fresh, ttlMs).catch(() => {});
    return fresh;
  })();

  e.value = valuePromise;
  entries.set(key, e);
  valuePromise.catch(() => { if (entries.get(key) === e) entries.delete(key); });
  return valuePromise;
}

/** Empties the cache. Used by the tests. */
export function resetWarm(): void {
  entries.clear();
  warnedOversizeKeys.clear();
}

/** One pass: refresh what is due and in use, forget what nobody reads. */
export function sweep(now = Date.now()): void {
  for (const [key, e] of entries) {
    if (!e.pinned && now - e.readAt > DROP_MS) entries.delete(key);
    else if (now >= e.refreshAfter && (e.pinned || now - e.readAt < ACTIVE_MS)) refresh(key, e);
  }
}

/** True once startKeepWarm ran: the process is serving for real (the tests never start it). */
export const keepWarmStarted = () => log !== null;

/** Loads `boot` one at a time, then sweeps every 30-45 s until the process ends. Called once from index.ts, after listen. */
export function startKeepWarm(logger: FastifyBaseLogger, boot: Record<string, () => Promise<unknown>>): void {
  log = logger;
  for (const [key, run] of Object.entries(boot)) inBackground(`boot:${key}`, run);
  const tick = () => {
    sweep();
    setTimeout(tick, SWEEP_MS * (1 + Math.random() / 2)).unref();
  };
  tick();
}
