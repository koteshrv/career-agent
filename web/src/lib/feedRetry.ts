import type { JobsResponse } from './api';

export const MAX_FEED_RETRY_ATTEMPTS = 4;
export const DEFAULT_RETRY_AFTER_SECS = 5;
export const MAX_TOTAL_RETRY_TIME_MS = 60_000;
export const MAX_BACKOFF_DELAY_MS = 30_000;

export const RETRYING_FEED_MESSAGE = 'Busy right now, retrying...';
export const BUSY_FEED_TITLE = 'The site is busy right now';
export const BUSY_FEED_BODY = 'The site is busy right now. Please try again shortly.';
export const SHOWING_LAST_LOADED_REFRESHING = 'Showing the last loaded jobs, refreshing...';
export const SHOWING_LAST_LOADED_BUSY = 'Showing the last loaded jobs. The site is busy right now, try again shortly.';
export const SEARCH_UNAVAILABLE_MESSAGE = 'Search is busy, retrying...';
export const SEARCH_UNAVAILABLE_TITLE = 'Search is busy right now';
export const SEARCH_UNAVAILABLE_BODY = 'Search is busy right now. Please try again shortly.';

/**
 * Returns true if the error is specifically a search_unavailable error (HTTP 503 or code 'search_unavailable').
 */
export function isSearchUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = 'status' in error ? (error as { status: unknown }).status : undefined;
  const code = 'code' in error ? (error as { code: unknown }).code : undefined;
  return (status === 503 && code === 'search_unavailable') || code === 'search_unavailable';
}

/**
 * Returns true if the error is temporary and safe to retry automatically:
 * - HTTP 503 Service Unavailable (with code 'busy' or 'search_unavailable' or without)
 * - 5xx server errors
 * - Network errors (fetch failure, connection dropped)
 * Non-503 4xx client errors (400, 401, 403, 404, 429, etc.) return false.
 */
export function isRetryableFeedError(error: unknown): boolean {
  if (!error) return false;

  // Check HTTP status code if present
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status: unknown }).status;
    if (typeof status === 'number') {
      // 4xx client errors must not be retried
      if (status >= 400 && status < 500) {
        return false;
      }
      // 503 Service Unavailable or any 5xx server error
      if (status === 503 || status >= 500) {
        return true;
      }
    }
  }

  // Check machine-readable code
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (code === 'busy' || code === 'network_error' || code === 'search_unavailable') {
      return true;
    }
  }

  // Check network error patterns
  if (error instanceof TypeError) {
    // Browsers throw TypeError on network failure during fetch
    return true;
  }
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name: unknown }).name;
    if (name === 'NetworkError') return true;
  }
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (
      msg.includes('network') ||
      msg.includes('failed to fetch') ||
      msg.includes('load failed') ||
      msg.includes('networkrequestfailed')
    ) {
      return true;
    }
  }

  return false;
}

export interface RetryDelayOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterFn?: () => number;
}

/**
 * Computes backoff delay in milliseconds.
 * - Honors Retry-After seconds when present and positive.
 * - Otherwise starts at 5s base delay and applies exponential backoff for attempt 1..4.
 * - Adds jitter (0..1000ms by default).
 * - Caps per-attempt delay at maxDelayMs (default 30s).
 */
export function computeRetryDelay(
  attempt: number,
  retryAfterSecs?: number | null,
  options?: RetryDelayOptions
): number {
  const maxDelay = options?.maxDelayMs ?? MAX_BACKOFF_DELAY_MS;
  let base: number;

  if (typeof retryAfterSecs === 'number' && Number.isFinite(retryAfterSecs) && retryAfterSecs > 0) {
    base = retryAfterSecs * 1000;
  } else {
    const baseDelay = options?.baseDelayMs ?? DEFAULT_RETRY_AFTER_SECS * 1000;
    const factor = Math.pow(2, Math.max(0, attempt - 1));
    base = baseDelay * factor;
  }

  const clampedBase = Math.min(base, maxDelay);
  const jitterRatio = options?.jitterFn ? options.jitterFn() : Math.random();
  const jitterMs = Math.round(jitterRatio * 1000);

  return clampedBase + jitterMs;
}

/**
 * Checks whether another retry attempt can be scheduled:
 * - Error must be retryable.
 * - Current attempt must not exceed maxAttempts (up to 4 attempts).
 * - Total elapsed retry time must not exceed maxTotalTimeMs (caps UI retry loop).
 */
export function canRetryFeed(
  attempt: number,
  totalElapsedMs: number,
  error: unknown,
  options?: { maxAttempts?: number; maxTotalTimeMs?: number }
): boolean {
  const maxAttempts = options?.maxAttempts ?? MAX_FEED_RETRY_ATTEMPTS;
  const maxTotalTimeMs = options?.maxTotalTimeMs ?? MAX_TOTAL_RETRY_TIME_MS;

  if (!isRetryableFeedError(error)) return false;
  if (attempt > maxAttempts) return false;
  if (totalElapsedMs >= maxTotalTimeMs) return false;

  return true;
}

export const FEED_STORAGE_KEY = 'ca_last_feed';

interface CachedFeedEntry {
  key: string;
  data: JobsResponse;
  savedAt: number;
}

let inMemoryFeed: CachedFeedEntry | null = null;

function getSessionStorage(): Storage | undefined {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
    if (typeof sessionStorage !== 'undefined') {
      return sessionStorage;
    }
  } catch {
    /* storage blocked */
  }
  return undefined;
}

/**
 * Saves successfully loaded feed in memory and sessionStorage.
 * Storage calls are wrapped in try/catch to protect against blocked/quota-exceeded storage.
 */
export function saveLastFeed(
  key: string,
  data: JobsResponse,
  storage: Storage | undefined = getSessionStorage()
): void {
  if (!data || !Array.isArray(data.jobs)) return;
  inMemoryFeed = { key, data, savedAt: Date.now() };

  if (storage) {
    try {
      storage.setItem(
        FEED_STORAGE_KEY,
        JSON.stringify({ key, data, savedAt: inMemoryFeed.savedAt })
      );
    } catch {
      /* storage blocked or quota exceeded */
    }
  }
}

/**
 * Loads the last successfully loaded feed from memory, falling back to sessionStorage.
 */
export function loadLastFeed(
  key?: string,
  storage: Storage | undefined = getSessionStorage()
): JobsResponse | null {
  if (inMemoryFeed && (!key || inMemoryFeed.key === key)) {
    return inMemoryFeed.data;
  }

  if (storage) {
    try {
      const raw = storage.getItem(FEED_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.data && Array.isArray(parsed.data.jobs)) {
          if (!inMemoryFeed) {
            inMemoryFeed = {
              key: parsed.key,
              data: parsed.data,
              savedAt: parsed.savedAt || Date.now(),
            };
          }
          if (!key || parsed.key === key) {
            return parsed.data;
          }
        }
      }
    } catch {
      /* storage blocked or corrupted JSON */
    }
  }

  return inMemoryFeed?.data ?? null;
}

/**
 * Clears the cached feed in memory and sessionStorage.
 */
export function clearLastFeed(storage: Storage | undefined = getSessionStorage()): void {
  inMemoryFeed = null;
  if (storage) {
    try {
      storage.removeItem(FEED_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}
