/**
 * The Settings "Test connection" button: one cheap, read-only call per mode. Never throws; the message is shown as is.
 * Side panel only (reads the token or key). Keys and tokens appear in no message.
 */
import { HOSTED_API } from './api';
import { testProvider } from './providers';
import { isConnected, type ByokConfig, type LocalConfig } from './mode';
import type { Connection } from '../types';

type Fetch = typeof fetch;
export type TestResult = { ok: boolean; message: string };

const hostOf = (u: string) => new URL(u).host;

/** GET {base}/v1/selfhost/status with the bearer token (the contract's status route: version, AI, crawler). */
export async function testLocal(cfg: LocalConfig, f: Fetch = fetch): Promise<TestResult> {
  if (!cfg.token) return { ok: false, message: 'Paste the token from your server: web app → Settings → Self-host.' };
  let res: Response;
  try {
    res = await f(`${cfg.baseUrl}/v1/selfhost/status`, { headers: { Authorization: `Bearer ${cfg.token}` }, credentials: 'omit', signal: AbortSignal.timeout(10_000) });
  } catch {
    return { ok: false, message: `Can't reach ${hostOf(cfg.baseUrl)}. Is the server running (docker compose up) and is the address right?` };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, message: 'The server answered but did not accept this token. Copy it again from Settings → Self-host (it changes if you rotated it).' };
  if (res.status === 421) return { ok: false, message: 'The server refused this address (its ALLOWED_HOSTS list). Use localhost or 127.0.0.1.' };
  if (res.status === 404) return { ok: false, message: 'Something answered at that address, but it is not a CareerAgent server (no /v1/selfhost/status).' };
  if (!res.ok) return { ok: false, message: `The server answered with error ${res.status}. Check its logs.` };
  const s = (await res.json().catch(() => null)) as { version?: unknown; ai?: { configured?: boolean; kind?: string; model?: string }; crawler?: { jobs_active?: number } } | null;
  const ai = s?.ai?.configured ? `AI: ${String(s.ai.kind).slice(0, 20)} ${String(s.ai.model).slice(0, 60)}` : 'AI not set up on the server yet (add a provider in its Settings)';
  const jobs = typeof s?.crawler?.jobs_active === 'number' ? `. ${s.crawler.jobs_active} jobs indexed` : '';
  return { ok: true, message: `Connected${typeof s?.version === 'string' ? ` to CareerAgent ${s.version.slice(0, 20)}` : ''}. ${ai}${jobs}.` };
}

/** Whether the CareerAgent sign-in works: GET /v1/ai/usage with the extension token. */
export async function testCloud(conn: Connection, f: Fetch = fetch): Promise<TestResult> {
  if (!isConnected(conn)) return { ok: false, message: 'Not signed in. Choose Sign in below.' };
  try {
    const res = await f(`${HOSTED_API}/v1/ai/usage`, { headers: { Authorization: `Bearer ${conn.token}` }, credentials: 'omit', signal: AbortSignal.timeout(10_000) });
    if (res.status === 401) return { ok: false, message: 'Your sign-in has expired. Open careeragent.fyi to reconnect.' };
    return res.ok ? { ok: true, message: `Signed in${conn.email ? ` as ${conn.email}` : ''}.` } : { ok: false, message: `CareerAgent answered with error ${res.status}. Try again in a minute.` };
  } catch {
    return { ok: false, message: "Can't reach api.careeragent.fyi. Check your connection." };
  }
}

/** A one-word completion with the user's own key. */
export async function testByok(cfg: ByokConfig, f: Fetch = fetch): Promise<TestResult> {
  const r = await testProvider(cfg, f);
  return r.ok ? { ok: true, message: `Works. ${cfg.model} answered in ${(r.ms / 1000).toFixed(1)} s.` } : { ok: false, message: r.error };
}
