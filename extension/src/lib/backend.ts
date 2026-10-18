/**
 * Calls to the backend the user chose under Settings → Connect to. Background worker and popup only (reads the token).
 *  - hosted:   https://api.careeragent.fyi with `Authorization: Bearer cae_…`. The signed-in dashboard mints the token
 *              (POST /v1/auth/extension-token, 7 days) and hands it over the bridge (set_hosted_token, src/lib/bridge.ts).
 *  - selfhost: the user's own CareerAgent at <baseUrl>, with a bearer token from <baseUrl>/api/login.
 * No cookies are sent to either.
 */
import { HOSTED_API, CAREERAGENT_WEB_URL } from './api';
import { BridgeError } from './messages';
import { getConnection, saveConnection, addApplication, getSettings, getApplications, getSentJobs, markJobSent } from './storage';
import type { Connection } from '../types';
import type { BoardJob, DraftJob, DraftResult, FieldMapping, FormField } from './ai-client';

/** The dashboard page that signs the user in if needed, mints an extension token and posts it to the extension. */
export const HOSTED_CONNECT_URL = `${CAREERAGENT_WEB_URL}/extension/connect`;
const HOSTED_TOKEN_PREFIX = 'cae_';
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

/** Signed in: a self-host token, or a hosted token that has not expired. */
export function isConnected(c: Connection, now = Date.now()): boolean {
  if (c.mode === 'selfhost') return !!c.token;
  return c.mode === 'hosted' && !!c.token && Date.parse(c.expiresAt ?? '') > now;
}

function authInit(c: Connection, init: RequestInit = {}): RequestInit {
  const headers = { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}) };
  return { ...init, headers, credentials: 'omit' };
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new BridgeError('UNREACHABLE', `Can't reach ${new URL(url).origin}. Is it running and online?`);
  }
}

function when(iso: unknown, retryAfterSecs: string | null): string {
  let d = typeof iso === 'string' ? new Date(iso) : null;
  if ((!d || Number.isNaN(d.getTime())) && retryAfterSecs && Number.isFinite(Number(retryAfterSecs))) d = new Date(Date.now() + Number(retryAfterSecs) * 1000);
  return d && !Number.isNaN(d.getTime()) ? ` It resets ${d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.` : '';
}

const LIMIT_TEXT: Record<string, string> = {
  minute: 'Too many AI requests this minute.',
  day: "You've used today's AI allowance.",
  month: "You've used this month's AI allowance.",
};

/** Turns a non-2xx answer into a BridgeError with a message the UI shows as is. Records a 404 so AI buttons hide. */
async function failure(c: Connection, res: Response): Promise<BridgeError> {
  const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string; detail?: unknown; scope?: string; resets_at?: string; resetsAt?: string };
  const said = typeof body.error === 'string' ? body.error : typeof body.detail === 'string' ? body.detail : '';
  if (res.status === 401) {
    await saveConnection({ ...c, token: undefined, expiresAt: undefined });
    return unauthenticated(c);
  }
  if (res.status === 404) {
    await saveConnection({ ...c, aiMissing: true });
    return new BridgeError('AI_UNAVAILABLE', 'This CareerAgent server does not offer AI form help yet. Update it to turn AI on.');
  }
  if (body.code === 'ai_limit' || res.status === 402) {
    const text = LIMIT_TEXT[body.scope ?? ''] ?? "You've reached your AI limit.";
    return new BridgeError('AI_LIMIT', `${text}${when(body.resets_at ?? body.resetsAt, res.headers.get('Retry-After'))}`);
  }
  if (body.code === 'ai_paused') return new BridgeError('AI_PAUSED', 'CareerAgent AI is paused for a moment. Try again later; autofill still works.');
  if (res.status === 429) return new BridgeError('RATE_LIMITED', said || 'Too many AI requests. Wait a minute and try again.');
  return new BridgeError('PROVIDER_ERROR', said || `CareerAgent answered ${res.status}. Try again in a minute.`);
}

function unauthenticated(c: Connection): BridgeError {
  return new BridgeError(
    'UNAUTHENTICATED',
    c.mode === 'hosted' ? 'Your CareerAgent sign-in for the extension has expired. Open careeragent.fyi (or extension Settings → Sign in) to reconnect.' : 'Your CareerAgent login expired. Log in again in the extension Settings.'
  );
}

async function aiCall<T>(op: AiOp, body: unknown): Promise<T> {
  const c = await getConnection();
  if (c.aiMissing) throw new BridgeError('AI_UNAVAILABLE', 'This CareerAgent server does not offer AI form help yet. Update it to turn AI on.');
  if (c.mode !== 'none' && !isConnected(c)) throw unauthenticated(c);
  const res = await send(aiUrl(c, op), authInit(c, { method: 'POST', body: JSON.stringify(body) }));
  if (!res.ok) throw await failure(c, res);
  return (await res.json()) as T;
}

export async function autofillMap(fields: FormField[]): Promise<FieldMapping[]> {
  const out = await aiCall<{ mappings?: FieldMapping[] }>('autofill-map', { fields });
  return Array.isArray(out.mappings) ? out.mappings : [];
}

export async function draftAnswer(question: string, job: DraftJob, maxWords?: number): Promise<DraftResult> {
  const out = await aiCall<Partial<DraftResult>>('draft-answer', { question, job, ...(maxWords ? { max_words: Math.min(Math.max(Math.round(maxWords), 10), 150) } : {}) });
  return { answer: String(out.answer ?? ''), grounded: out.grounded === true, notes: String(out.notes ?? '') };
}

export async function aiStatus(): Promise<{ connected: boolean; ai: boolean; mode: Connection['mode'] }> {
  const c = await getConnection();
  const connected = isConnected(c);
  return { connected, ai: connected && !c.aiMissing, mode: c.mode };
}

// ------------------------------------------------------------------ connecting

/** Settings chose hosted: keeps a hosted token already handed over, otherwise waits for one (Sign in). */
export async function connectHosted(): Promise<Connection> {
  const c = await getConnection();
  const next: Connection = c.mode === 'hosted' ? c : { mode: 'hosted' };
  await saveConnection(next);
  return next;
}

/**
 * Bridge set_hosted_token: the dashboard's token for this browser. Ignored while the user has chosen a self-hosted
 * CareerAgent; otherwise it connects hosted (a signed-in dashboard plus this extension is that choice).
 */
export async function setHostedToken(token: string, expiresAt: string, email?: string): Promise<{ saved: boolean }> {
  if (!token.startsWith(HOSTED_TOKEN_PREFIX) || token.length > 512 || /\s/.test(token)) throw new BridgeError('BAD_PAYLOAD', 'token must be a cae_ extension token');
  if (!(Date.parse(expiresAt) > Date.now())) throw new BridgeError('BAD_PAYLOAD', 'expiresAt must be a future ISO time');
  const c = await getConnection();
  if (c.mode === 'selfhost') return { saved: false };
  await saveConnection({ mode: 'hosted', token, expiresAt, ...(email ? { email } : {}) });
  return { saved: true };
}

/** Bridge clear_hosted_token (dashboard sign-out). */
export async function clearHostedToken(): Promise<{ cleared: boolean }> {
  const c = await getConnection();
  if (c.mode !== 'hosted') return { cleared: false };
  await saveConnection({ mode: 'hosted' });
  return { cleared: true };
}

/** For bridge ping: lets the dashboard re-mint before the token runs out. */
export async function hostedTokenState(): Promise<{ mode: Connection['mode']; expiresAt: string | null }> {
  const c = await getConnection();
  return { mode: c.mode, expiresAt: c.mode === 'hosted' && isConnected(c) ? c.expiresAt! : null };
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
