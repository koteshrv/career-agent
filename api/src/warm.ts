import type { FastifyBaseLogger } from 'fastify';
import { mark } from './timing';

/**
 * Lists that are slow to compute and fine to be slightly old (the default feed, companies, countries, sitemap shards).
 * A reader never waits once a value exists: past its refresh time it gets the old value while a background job replaces
 * it. A sweep (startKeepWarm, production only) also refreshes what readers are using before they ask, so an idle spell
 * does not leave them a stale list either.
 *
 * Background work runs strictly one job at a time, so on the Pi it holds at most one pool connection however many
 * lists come due together, and a slow refresh delays the next one rather than stacking on it.
 * ponytail: in-process, one API process. Move the values to Redis if the API ever runs as several replicas.
 */
const MAX_ENTRIES = 200; // keys come from query strings: bounded, least recently read goes first
const ACTIVE_MS = 15 * 60_000; // the sweep keeps a list warm this long after its last read
const DROP_MS = 6 * 3600_000; // unread this long: gone, so a one-off key never serves a days-old list
const SWEEP_MS = 30_000;

interface Entry<T> { load: () => Promise<T>; ttlMs: number; value: Promise<T>; refreshAfter: number; readAt: number; pinned: boolean }
const entries = new Map<string, Entry<any>>();
const queued = new Set<string>();
let tail: Promise<unknown> = Promise.resolve();
let log: FastifyBaseLogger | null = null;

/** Queues `run` behind any other background job; a key already queued or running is not queued again. Failures are logged, never thrown. */
export function inBackground(key: string, run: () => Promise<unknown>): void {
  if (queued.has(key)) return;
  queued.add(key);
  tail = tail.then(run).catch((err) => log?.warn({ err, key }, 'Background refresh failed')).finally(() => queued.delete(key));
}

/** Refresh at 80-100% of the TTL, so lists loaded together do not all come due together. */
const jittered = (ttlMs: number) => Date.now() + ttlMs * (0.8 + Math.random() * 0.2);

function refresh(key: string, e: Entry<any>): void {
  inBackground(`warm:${key}`, async () => {
    try {
      const value = await e.load();
      e.value = Promise.resolve(value);
      e.refreshAfter = jittered(e.ttlMs);
    } catch (err) {
      e.refreshAfter = Date.now() + e.ttlMs / 4; // keep serving the old list; try again sooner than a full TTL
      throw err;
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
  const value = load();
  const e: Entry<T> = { load, ttlMs, value, refreshAfter: jittered(ttlMs), readAt: now, pinned };
  entries.set(key, e);
  value.catch(() => { if (entries.get(key) === e) entries.delete(key); });
  return value;
}

/** Empties the cache. Used by the tests. */
export function resetWarm(): void {
  entries.clear();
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
