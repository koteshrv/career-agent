/**
 * Account writes, one chain per key (a pipeline id, 'details', a draft key): a later write for a key never starts
 * before an earlier one finished, so an older PUT cannot land after a newer one. A failed write waits in a retry list
 * (latest per key; a newer write for the key replaces it) and is retried with backoff, on `online` and on the next write.
 * Pure: timers are injected so the tests drive it directly.
 */
export type SyncState = 'saved' | 'saving' | 'failed';

export interface SyncQueue {
  /** Runs `run` after the key's earlier writes. `onError` is told of each failure (the retry list keeps it). */
  enqueue(key: string, run: () => Promise<unknown>): void;
  /** Re-runs every failed write now. */
  retry(): void;
  /** Writes in flight or failed: a refresh from the account would put back older data. */
  unsaved(): boolean;
  state(): SyncState;
  clear(): void;
}

export function createSyncQueue(opts: {
  onChange?: () => void;
  onError?: (key: string, err: unknown) => void;
  /** Backoff timer; defaults to setTimeout. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  /** False for an error a retry cannot fix (a 4xx): the write is reported and dropped, not kept. */
  retryable?: (err: unknown) => boolean;
  maxDelayMs?: number;
}): SyncQueue {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const maxDelay = opts.maxDelayMs ?? 30_000;
  const tails = new Map<string, Promise<void>>();
  const inflight = new Map<string, number>();
  const failedRuns = new Map<string, () => Promise<unknown>>();
  let attempts = 0;
  let timerSet = false;
  let epoch = 0;
  const changed = () => opts.onChange?.();

  const scheduleRetry = () => {
    if (timerSet || !failedRuns.size) return;
    timerSet = true;
    const delay = Math.min(maxDelay, 1000 * 2 ** attempts++);
    const at = epoch;
    setTimer(() => {
      timerSet = false;
      if (at === epoch) retry();
    }, delay);
  };

  function start(key: string, run: () => Promise<unknown>) {
    failedRuns.delete(key); // this write supersedes a failed older one
    inflight.set(key, (inflight.get(key) ?? 0) + 1);
    const at = epoch;
    const task = (tails.get(key) ?? Promise.resolve()).then(async () => {
      if (at !== epoch) return;
      try {
        await run();
        attempts = 0;
      } catch (err) {
        // Only the newest write for the key may wait for a retry; an older failure is already superseded.
        if (inflight.get(key) === 1 && (opts.retryable?.(err) ?? true)) failedRuns.set(key, run);
        opts.onError?.(key, err);
      } finally {
        inflight.set(key, (inflight.get(key) ?? 1) - 1);
        if (inflight.get(key) === 0) { inflight.delete(key); if (tails.get(key) === task) tails.delete(key); }
        if (at === epoch) { scheduleRetry(); changed(); }
      }
    });
    tails.set(key, task);
    changed();
  }

  function retry(except?: string) {
    for (const [key, run] of [...failedRuns]) if (key !== except && !inflight.has(key)) start(key, run);
  }

  return {
    enqueue(key, run) {
      retry(key); // the next save retries the earlier failures
      start(key, run);
    },
    retry: () => retry(),
    unsaved: () => inflight.size > 0 || failedRuns.size > 0,
    state: () => (inflight.size > 0 ? 'saving' : failedRuns.size > 0 ? 'failed' : 'saved'),
    clear() {
      epoch++;
      tails.clear();
      inflight.clear();
      failedRuns.clear();
      attempts = 0;
      timerSet = false;
      changed();
    },
  };
}
