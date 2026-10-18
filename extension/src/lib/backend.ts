/**
 * Calls to the backend the user chose under Settings → Connect to. Background worker and popup only (reads the token).
 *  - hosted:   https://api.careeragent.fyi, authenticated by the careeragent.fyi session cookie (credentials: include).
 *  - selfhost: the user's own CareerAgent at <baseUrl>, authenticated by a bearer token from <baseUrl>/api/login.
 */
import { HOSTED_API, CAREERAGENT_WEB_URL } from './api';
import { BridgeError } from './messages';
import { getConnection, saveConnection, addApplication, getSettings, getApplications, getSentJobs, markJobSent } from './storage';
import type { Connection } from '../types';
import type { BoardJob, DraftJob, DraftResult, FieldMapping, FormField } from './ai-client';

export const HOSTED_SIGNIN_URL = `${CAREERAGENT_WEB_URL}/signin`;
type AiOp = 'autofill-map' | 'draft-answer';

/** Validates the self-host URL typed in Settings; `permission` is the optional host permission to request for it. */
export function parseBackendUrl(raw: string): { base: string; insecure: boolean; permission: string } {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new BridgeError('BAD_PAYLOAD', 'Enter your CareerAgent address, e.g. http://localhost:8000');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BridgeError('BAD_PAYLOAD', 'The address must start with http:// or https://');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  return { base: (u.origin + u.pathname).replace(/\/+$/, ''), insecure: u.protocol === 'http:' && !local, permission: `${u.protocol}//${u.hostname}/*` };
}

export function aiUrl(c: Connection, op: AiOp): string {
  if (c.mode === 'hosted') return `${HOSTED_API}/v1/ai/${op}`;
  if (c.mode === 'selfhost' && c.baseUrl) return `${c.baseUrl}/api/ai/${op}`;
  throw new BridgeError('NOT_CONNECTED', 'Connect the extension to CareerAgent (Settings → Connect to) to use AI.');
}

function authInit(c: Connection, init: RequestInit = {}): RequestInit {
  const headers = { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(c.mode === 'selfhost' && c.token ? { Authorization: `Bearer ${c.token}` } : {}) };
  return { ...init, headers, credentials: c.mode === 'hosted' ? 'include' : 'omit' };
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new BridgeError('UNREACHABLE', `Can't reach ${new URL(url).origin}. Is it running and online?`);
  }
}

function when(iso: unknown): string {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? ` It resets ${d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.` : '';
}

/** Turns a non-2xx answer into a BridgeError with a message the UI shows as is. Records a 404 so AI buttons hide. */
async function failure(c: Connection, res: Response): Promise<BridgeError> {
  const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string; detail?: unknown; resets_at?: string; resetsAt?: string };
  const said = typeof body.error === 'string' ? body.error : typeof body.detail === 'string' ? body.detail : '';
  if (res.status === 401) {
    if (c.mode === 'selfhost') await saveConnection({ ...c, token: undefined });
    else await saveConnection({ ...c, email: undefined });
    return new BridgeError('UNAUTHENTICATED', c.mode === 'hosted' ? 'Sign in to CareerAgent first (extension Settings → Connect to).' : 'Your CareerAgent login expired. Log in again in the extension Settings.');
  }
  if (res.status === 404) {
    await saveConnection({ ...c, aiMissing: true });
    return new BridgeError('AI_UNAVAILABLE', 'This CareerAgent server does not offer AI form help yet. Update it to turn AI on.');
  }
  if (body.code === 'ai_limit' || res.status === 402) return new BridgeError('AI_LIMIT', `You've reached your AI limit.${when(body.resets_at ?? body.resetsAt)}`);
  if (body.code === 'ai_paused') return new BridgeError('AI_PAUSED', 'CareerAgent AI is paused for a moment. Try again later; autofill still works.');
  if (res.status === 429) return new BridgeError('RATE_LIMITED', said || 'Too many AI requests. Wait a minute and try again.');
  return new BridgeError('PROVIDER_ERROR', said || `CareerAgent answered ${res.status}. Try again in a minute.`);
}

async function aiCall<T>(op: AiOp, body: unknown): Promise<T> {
  const c = await getConnection();
  if (c.aiMissing) throw new BridgeError('AI_UNAVAILABLE', 'This CareerAgent server does not offer AI form help yet. Update it to turn AI on.');
  if (c.mode === 'selfhost' && !c.token) throw new BridgeError('UNAUTHENTICATED', 'Log in to your CareerAgent in the extension Settings.');
  const res = await send(aiUrl(c, op), authInit(c, { method: 'POST', body: JSON.stringify(body) }));
  if (!res.ok) throw await failure(c, res);
  return (await res.json()) as T;
}

export async function autofillMap(fields: FormField[]): Promise<FieldMapping[]> {
  const out = await aiCall<{ mappings?: FieldMapping[] }>('autofill-map', { fields });
  return Array.isArray(out.mappings) ? out.mappings : [];
}

export async function draftAnswer(question: string, job: DraftJob): Promise<DraftResult> {
  const out = await aiCall<Partial<DraftResult>>('draft-answer', { question, job });
  return { answer: String(out.answer ?? ''), grounded: out.grounded === true, notes: String(out.notes ?? '') };
}

export async function aiStatus(): Promise<{ connected: boolean; ai: boolean; mode: Connection['mode'] }> {
  const c = await getConnection();
  const connected = c.mode === 'hosted' || (c.mode === 'selfhost' && !!c.token);
  return { connected, ai: connected && !c.aiMissing, mode: c.mode };
}

// ------------------------------------------------------------------ connecting

/** hosted: reads the careeragent.fyi session. Returns the account email, or null when signed out. */
export async function connectHosted(): Promise<string | null> {
  const c: Connection = { mode: 'hosted' };
  const res = await send(`${HOSTED_API}/v1/auth/session`, authInit(c));
  if (res.status === 401) {
    await saveConnection(c);
    return null;
  }
  if (!res.ok) throw await failure(c, res);
  const email = String(((await res.json()) as { user?: { email?: string } })?.user?.email ?? '') || undefined;
  await saveConnection({ ...c, email });
  return email ?? null;
}

/** selfhost: the caller requests the host permission first (it needs the click's user gesture), then this logs in. */
export async function loginSelfHost(rawUrl: string, username: string, password: string): Promise<Connection> {
  const { base } = parseBackendUrl(rawUrl);
  if (!username.trim() || !password) throw new BridgeError('BAD_PAYLOAD', 'Enter your CareerAgent username and password.');
  const res = await send(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: username.trim(), password }), credentials: 'omit' });
  if (res.status === 401) throw new BridgeError('UNAUTHENTICATED', 'Wrong username or password.');
  if (!res.ok) throw new BridgeError('PROVIDER_ERROR', `${base} answered ${res.status}. Is this your CareerAgent address?`);
  const token = String(((await res.json()) as { token?: string }).token ?? '');
  if (!token) throw new BridgeError('PROVIDER_ERROR', `${base} did not return a login token.`);
  const c: Connection = { mode: 'selfhost', baseUrl: base, username: username.trim(), token };
  await saveConnection(c);
  return c;
}

export async function disconnect(): Promise<void> {
  await saveConnection({ mode: 'none' });
}

// ------------------------------------------------------------------ Queue button (LinkedIn / Naukri)

/** selfhost: POSTs the posting to <base>/api/jobs/extension/batch. Otherwise it goes into the extension pipeline as Saved, which the dashboard reads over the bridge. */
export async function queueJob(job: BoardJob): Promise<{ where: 'selfhost' | 'pipeline' }> {
  const c = await getConnection();
  if (c.mode === 'selfhost') {
    if (!c.token) throw new BridgeError('UNAUTHENTICATED', 'Log in to your CareerAgent in the extension Settings.');
    const { url, page_title, title, company, description } = job;
    const res = await send(`${c.baseUrl}/api/jobs/extension/batch`, authInit(c, { method: 'POST', body: JSON.stringify({ jobs: [{ url, page_title, title, company, description }] }) }));
    if (res.status === 401) throw await failure(c, res);
    if (!res.ok) throw new BridgeError('PROVIDER_ERROR', `${c.baseUrl} answered ${res.status} when sending the job.`);
    await markJobSent(url);
    return { where: 'selfhost' };
  }
  const site = new URL(job.url).hostname.includes('naukri') ? 'naukri' : 'linkedin';
  await addApplication({ title: job.title || job.page_title, company: job.company, url: job.url, atsProvider: site, status: 'SAVED', followUpDays: (await getSettings()).followUpDays });
  return { where: 'pipeline' };
}

/** What the Queue button shows for a posting: already sent (selfhost) or already in the pipeline (otherwise). */
export async function queueState(url: string): Promise<{ mode: Connection['mode']; done: boolean }> {
  const c = await getConnection();
  const done = c.mode === 'selfhost' ? (await getSentJobs()).includes(url) : (await getApplications()).some((a) => a.url === url);
  return { mode: c.mode, done };
}
