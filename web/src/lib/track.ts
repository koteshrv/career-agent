export interface TrackEvent {
  name: string;
  props?: Record<string, string | number | boolean>;
  route?: string;
}

export interface ClientErrorInfo {
  message: string;
  source?: string;
  line?: number;
  col?: number;
  route?: string;
  stack?: string;
}

const MAX_BATCH = 20;
const FLUSH_DELAY_MS = 500;

let queue: TrackEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

let recentErrorTimestamps: number[] = [];
const recentErrorMessages = new Map<string, number>();

function getApiBaseUrl(): string {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env) {
      const defaultUrl = import.meta.env.DEV ? '' : (import.meta.env.VITE_API_BASE_URL || 'https://api.careeragent.fyi');
      return import.meta.env.DEV && typeof window !== 'undefined'
        ? (localStorage.getItem('careeragent_api_url') || defaultUrl)
        : defaultUrl;
    }
  } catch {
    // ignore
  }
  return '';
}

/**
 * Checks whether the visitor has requested Do Not Track.
 * Returns true if navigator.doNotTrack === '1' (or msDoNotTrack === '1' or window.doNotTrack === '1').
 */
export function isDoNotTrack(): boolean {
  if (typeof navigator !== 'undefined') {
    if (navigator.doNotTrack === '1' || (navigator as unknown as { msDoNotTrack?: string }).msDoNotTrack === '1') {
      return true;
    }
  }
  if (typeof window !== 'undefined' && (window as unknown as { doNotTrack?: string }).doNotTrack === '1') {
    return true;
  }
  return false;
}

/**
 * Sanitizes event props:
 * - Keeps only string, number, and boolean primitives.
 * - Strips any email addresses or long free-form text.
 * - Enforces max 100 chars per string value and <= 1024 bytes total payload.
 */
export function sanitizeProps(props?: Record<string, unknown>): Record<string, string | number | boolean> | undefined {
  if (!props || typeof props !== 'object') return undefined;

  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(props)) {
    // Drop undefined, null, symbol, functions, nested objects/arrays
    if (value === null || value === undefined) continue;
    const type = typeof value;
    if (type === 'boolean' || type === 'number') {
      result[key] = value as number | boolean;
    } else if (type === 'string') {
      const str = value as string;
      // Skip strings that look like emails or tokens
      if (str.includes('@') || str.length > 200) continue;
      result[key] = str.slice(0, 100);
    }
  }

  if (Object.keys(result).length === 0) return undefined;

  try {
    const json = JSON.stringify(result);
    if (json.length > 1024) return undefined;
  } catch {
    return undefined;
  }

  return result;
}

/**
 * Strips query strings, emails, bearer tokens, JWTs, and long hash tokens from message and stack trace.
 */
export function sanitizeErrorText(text: string): string {
  if (!text) return '';
  return text
    // Strip emails
    .replace(/[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/g, '[email]')
    // Strip query strings (e.g. ?foo=bar&baz=1)
    .replace(/\?[a-zA-Z0-9_=&%.-]+/g, '?[query]')
    // Strip Bearer tokens
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+\b/gi, 'Bearer [token]')
    // Strip JWT tokens
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]+)?\b/g, '[token]')
    // Strip known token prefixes (cae_..., tok_..., key_...)
    .replace(/\b(cae_|tok_|key_|secret_|auth_)[a-zA-Z0-9_-]{8,}\b/gi, '[token]')
    // Strip long hex hashes (>= 32 chars)
    .replace(/\b[0-9a-fA-F]{32,}\b/g, '[hash]');
}

/**
 * Sends queued events to /v1/events in batches of up to 20.
 * Uses fetch with keepalive: true (or navigator.sendBeacon during page unload).
 */
export async function flushEvents(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (queue.length === 0) return;

  const batch = queue.splice(0, MAX_BATCH);
  const baseUrl = getApiBaseUrl();
  const url = `${baseUrl}/v1/events`;
  const body = JSON.stringify({ events: batch });

  let beaconSent = false;
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.sendBeacon === 'function' &&
    typeof document !== 'undefined' &&
    document.visibilityState === 'hidden'
  ) {
    try {
      beaconSent = navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
    } catch {
      beaconSent = false;
    }
  }

  if (!beaconSent && typeof fetch === 'function') {
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
        credentials: 'include',
      }).catch(() => {});
    } catch {
      // Ignore network transport failures
    }
  }

  if (queue.length > 0 && typeof setTimeout !== 'undefined') {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushEvents();
    }, FLUSH_DELAY_MS);
  }
}

/**
 * Batches and records an analytics event without cookies, localStorage IDs, or third-party libraries.
 * Skips tracking when Do Not Track is enabled.
 */
export function track(name: string, props?: Record<string, unknown>): void {
  if (isDoNotTrack()) return;

  const route = typeof window !== 'undefined' && window.location ? window.location.pathname : undefined;
  const sanitized = sanitizeProps(props);

  queue.push({
    name,
    ...(sanitized ? { props: sanitized } : {}),
    ...(route ? { route } : {}),
  });

  if (queue.length >= MAX_BATCH) {
    void flushEvents();
  } else if (!flushTimer && typeof setTimeout !== 'undefined') {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushEvents();
    }, FLUSH_DELAY_MS);
  }
}

/**
 * Reports a client-side runtime error to /v1/client-errors.
 * - Throttled to max 5 per minute.
 * - Deduplicated by message.
 * - Strips query strings, emails, and tokens.
 * - Clamps message <= 300 chars and stack <= 1500 chars.
 */
export function reportClientError(errOrInfo: unknown, context?: Partial<ClientErrorInfo>): void {
  if (isDoNotTrack()) return;

  let message = 'Unknown error';
  let stack: string | undefined;
  let source: string | undefined = context?.source;
  let line: number | undefined = context?.line;
  let col: number | undefined = context?.col;
  let route: string | undefined = context?.route;

  if (errOrInfo instanceof Error) {
    message = errOrInfo.message || errOrInfo.name;
    stack = errOrInfo.stack;
  } else if (typeof errOrInfo === 'string') {
    message = errOrInfo;
  } else if (errOrInfo && typeof errOrInfo === 'object') {
    const obj = errOrInfo as Record<string, unknown>;
    if (typeof obj.message === 'string') message = obj.message;
    if (typeof obj.stack === 'string') stack = obj.stack;
    if (typeof obj.source === 'string') source = obj.source;
    if (typeof obj.line === 'number') line = obj.line;
    if (typeof obj.col === 'number') col = obj.col;
    if (typeof obj.route === 'string') route = obj.route;
  }

  if (context?.stack) stack = context.stack;
  if (!route && typeof window !== 'undefined' && window.location) {
    route = window.location.pathname;
  }

  const now = Date.now();
  recentErrorTimestamps = recentErrorTimestamps.filter((t) => now - t < 60_000);
  if (recentErrorTimestamps.length >= 5) return;

  for (const [msg, t] of recentErrorMessages.entries()) {
    if (now - t > 60_000) recentErrorMessages.delete(msg);
  }

  const cleanMessage = sanitizeErrorText(message).slice(0, 300);
  if (recentErrorMessages.has(cleanMessage)) return;

  recentErrorTimestamps.push(now);
  recentErrorMessages.set(cleanMessage, now);

  const cleanStack = stack ? sanitizeErrorText(stack).slice(0, 1500) : undefined;

  const payload = {
    message: cleanMessage,
    ...(source ? { source: source.slice(0, 100) } : {}),
    ...(typeof line === 'number' ? { line } : {}),
    ...(typeof col === 'number' ? { col } : {}),
    ...(route ? { route: route.slice(0, 200) } : {}),
    ...(cleanStack ? { stack: cleanStack } : {}),
  };

  const baseUrl = getApiBaseUrl();
  const url = `${baseUrl}/v1/client-errors`;
  const body = JSON.stringify(payload);

  if (typeof fetch === 'function') {
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      credentials: 'include',
    }).catch(() => {});
  }
}

let errorTrackingInstalled = false;

/**
 * Initializes global error listeners:
 * - window.onerror
 * - unhandledrejection
 * - window.fetch hook (for network failures and 5xx responses)
 * - visibilitychange and pagehide listeners to flush pending analytics events
 */
export function initErrorTracking(): void {
  if (typeof window === 'undefined' || errorTrackingInstalled) return;
  errorTrackingInstalled = true;

  // Flush remaining events when leaving page
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flushEvents();
    });
  }
  window.addEventListener('pagehide', () => void flushEvents());

  // 1. window.onerror
  window.addEventListener('error', (event: ErrorEvent) => {
    reportClientError({
      message: event.message || 'Script error',
      source: event.filename,
      line: event.lineno,
      col: event.colno,
      stack: event.error?.stack,
    });
  });

  // 2. unhandledrejection
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    if (reason instanceof Error) {
      reportClientError(reason, { source: 'unhandledrejection' });
    } else {
      reportClientError({
        message: typeof reason === 'string' ? reason : 'Unhandled promise rejection',
        source: 'unhandledrejection',
      });
    }
  });

  // 3. failed-API-call hook on window.fetch
  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch;
    window.fetch = async function (...args: Parameters<typeof fetch>) {
      const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof Request ? args[0].url : String(args[0]);

      // Never intercept requests to analytics / client error endpoints
      if (url.includes('/v1/events') || url.includes('/v1/client-errors')) {
        return originalFetch.apply(this, args);
      }

      try {
        const res = await originalFetch.apply(this, args);
        if (res.status >= 500) {
          const route = url.replace(/^[a-z]+:\/\/[^/]+/i, '').split('?')[0];
          reportClientError({
            message: `API ${res.status}: ${route}`,
            source: 'fetch',
            route: typeof window !== 'undefined' && window.location ? window.location.pathname : undefined,
          });
        }
        return res;
      } catch (err) {
        const route = url.replace(/^[a-z]+:\/\/[^/]+/i, '').split('?')[0];
        reportClientError({
          message: err instanceof Error ? err.message : 'Network request failed',
          source: `api:${route}`,
          stack: err instanceof Error ? err.stack : undefined,
          route: typeof window !== 'undefined' && window.location ? window.location.pathname : undefined,
        });
        throw err;
      }
    };
  }
}

/** Reset internal queues and rate limits. For testing only. */
export function resetTrackingStateForTest(): void {
  queue = [];
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  recentErrorTimestamps = [];
  recentErrorMessages.clear();
}

/** Get copy of current event queue. For testing only. */
export function getEventQueueForTest(): TrackEvent[] {
  return [...queue];
}
