/**
 * Fetch client for the local FastAPI backend (selfhosted mode only).
 * Token handling and the NDJSON stream readers are ported from
 * career-agent frontend/src/lib/api.ts, minus axios and demo mode.
 * All paths are relative (/api/*): same origin in production, the Vite
 * dev proxy in development.
 */

export const TOKEN_KEY = 'authToken';
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string) => localStorage.setItem(TOKEN_KEY, token);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

/** The login name inside the local token (backend/core/auth.py: base64url JSON body + "." + signature). Display only. */
export function tokenUsername(token = getToken()): string | null {
  try {
    const body = (token || '').split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const u = JSON.parse(atob(body + '='.repeat((4 - (body.length % 4)) % 4)))?.u;
    return typeof u === 'string' && u ? u : null;
  } catch {
    return null;
  }
}

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function on401(): never {
  clearToken();
  if (window.location.pathname !== '/signin') window.location.href = '/signin';
  throw new HttpError(401, 'Not authenticated');
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function throwHttpError(res: Response): Promise<never> {
  let message = res.statusText;
  try {
    const text = await res.text();
    try {
      const body = JSON.parse(text);
      message = body?.detail || JSON.stringify(body);
    } catch {
      if (text) message = text;
    }
  } catch { /* keep statusText */ }
  throw new HttpError(res.status, message);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...authHeaders(),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) on401();
  if (!res.ok) await throwHttpError(res);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const get = <T>(path: string) => request<T>('GET', path);
export const post = <T>(path: string, body?: unknown) => request<T>('POST', path, body);
export const put = <T>(path: string, body?: unknown) => request<T>('PUT', path, body);
export const del = <T>(path: string) => request<T>('DELETE', path);

/**
 * Only the fields that differ from what GET returned. PUT /api/settings is a partial update, and the
 * secrets come back masked, so sending the whole object would write the mask over the real value.
 */
export const changedFields = <T extends Record<string, unknown>>(loaded: T, current: T): Partial<T> =>
  Object.fromEntries(Object.entries(current).filter(([k, v]) => loaded[k] !== v)) as Partial<T>;

/** Run the scrape now (the same call the Activity page's "Run sync now" makes). */
export const runSync = () => post('/api/run-sync');

/** POST a multipart form (file uploads). */
export async function postForm<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: authHeaders(), body: form });
  if (res.status === 401) on401();
  if (!res.ok) await throwHttpError(res);
  return res.json() as Promise<T>;
}

/** POST JSON and read the response as a binary blob (PDF compiles). */
export async function postBlob(path: string, body: unknown): Promise<Blob> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });
  if (res.status === 401) on401();
  if (!res.ok) await throwHttpError(res);
  return res.blob();
}

/** POST /api/login and store the bearer token. */
export async function login(username: string, password: string): Promise<void> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) await throwHttpError(res);
  const data = await res.json();
  setToken(data.token);
}

export interface NdjsonMessage {
  status: string;
  message?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any;
}

/**
 * POST and consume an NDJSON StreamingResponse line by line
 * (port of generateMaterialsStream).
 */
export async function ndjson(
  path: string,
  payload: unknown,
  onMessage: (message: NdjsonMessage) => void,
): Promise<void> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
  if (res.status === 401) on401();
  if (!res.ok) await throwHttpError(res);

  const reader = res.body?.getReader();
  if (!reader) throw new Error('No reader available');

  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n');
    while (boundary !== -1) {
      const line = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 1);
      if (line) {
        try {
          onMessage(JSON.parse(line));
        } catch (e) {
          console.error('Failed to parse NDJSON chunk:', line, e);
        }
      }
      boundary = buffer.indexOf('\n');
    }
  }
}

/** Async-generator variant for callers that prefer iteration (port of streamPlaybook). */
export async function* ndjsonStream(path: string, payload?: unknown): AsyncGenerator<NdjsonMessage> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
  if (res.status === 401) on401();
  if (!res.ok) await throwHttpError(res);
  if (!res.body) throw new Error('No response body');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim()) {
        try {
          yield JSON.parse(line);
        } catch {
          console.error('Failed to parse chunk', line);
        }
      }
    }
  }
}

/** Open the backend log/task WebSocket (token goes in the query string). */
export function ws(path = '/api/ws/logs'): WebSocket {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = getToken() || '';
  return new WebSocket(`${proto}//${window.location.host}${path}?token=${encodeURIComponent(token)}`);
}
