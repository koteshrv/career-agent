/**
 * Calls to the CareerAgent API (https://api.careeragent.fyi) with `Authorization: Bearer cae_…`. Background worker and
 * popup only (reads the token). The signed-in dashboard mints the token (POST /v1/auth/extension-token, 7 days) and
 * hands it over the bridge (set_hosted_token, src/lib/bridge.ts); it re-mints while the dashboard is in use. No cookies.
 */
import { HOSTED_API, CAREERAGENT_WEB_URL } from './api';
import { BridgeError } from './messages';
import { isAIMappableKey } from './autofill/canonical';
import { normalizeQuestion } from './answers';
import { saveLabelKeys, getConnection, saveConnection, addApplication, getSettings, getApplications, getByok } from './storage';
import * as gemini from './gemini';
import type { Connection, StoredResume } from '../types';
import type { BoardJob, DraftJob, DraftResult, FieldMapping, FormField, AiMode } from './ai-client';

/** The dashboard page that signs the user in if needed, mints an extension token and posts it to the extension. */
export const HOSTED_CONNECT_URL = `${CAREERAGENT_WEB_URL}/extension/connect`;
const HOSTED_TOKEN_PREFIX = 'cae_';
type AiOp = 'autofill-map' | 'draft-answer';

/** Signed in: a hosted token that has not expired. */
export function isConnected(c: Connection, now = Date.now()): boolean {
  return c.mode === 'hosted' && !!c.token && Date.parse(c.expiresAt ?? '') > now;
}

const AI_RETRY_MS = 10 * 60 * 1000;
/** The API said 404 for an AI route recently. Not forever: a deploy that adds the route fixes it without a sign-in. */
export function aiUnavailable(c: Connection, now = Date.now()): boolean {
  return !!c.aiMissing && now - (c.aiMissingAt ?? 0) < AI_RETRY_MS;
}

function authInit(c: Connection, init: RequestInit = {}): RequestInit {
  const headers = { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}) };
  return { ...init, headers, credentials: 'omit' };
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new BridgeError('UNREACHABLE', `Can't reach ${new URL(url).host}. Check your connection and try again.`);
  }
}

function when(iso: unknown, retryAfterSecs: string | null): string {
  let d = typeof iso === 'string' ? new Date(iso) : null;
  if ((!d || Number.isNaN(d.getTime())) && retryAfterSecs && Number.isFinite(Number(retryAfterSecs))) d = new Date(Date.now() + Number(retryAfterSecs) * 1000);
  return d && !Number.isNaN(d.getTime()) ? ` It resets ${d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.` : '';
}

const AI_MISSING_TEXT = "CareerAgent AI form help isn't available right now. Autofill still works.";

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
    return unauthenticated();
  }
  if (res.status === 404) {
    await saveConnection({ ...c, aiMissing: true, aiMissingAt: Date.now() });
    return new BridgeError('AI_UNAVAILABLE', AI_MISSING_TEXT);
  }
  if (body.code === 'ai_limit' || res.status === 402) {
    const text = LIMIT_TEXT[body.scope ?? ''] ?? "You've reached your AI limit.";
    return new BridgeError('AI_LIMIT', `${text}${when(body.resets_at ?? body.resetsAt, res.headers.get('Retry-After'))}`);
  }
  if (body.code === 'ai_paused') return new BridgeError('AI_PAUSED', 'CareerAgent AI is paused for a moment. Try again later; autofill still works.');
  if (res.status === 429) return new BridgeError('RATE_LIMITED', said || 'Too many AI requests. Wait a minute and try again.');
  return new BridgeError('PROVIDER_ERROR', said || `CareerAgent answered ${res.status}. Try again in a minute.`);
}

function unauthenticated(): BridgeError {
  return new BridgeError('UNAUTHENTICATED', 'Your CareerAgent sign-in for the extension has expired. Open careeragent.fyi (or extension Settings → Sign in) to reconnect.');
}

async function aiCall<T>(op: AiOp, body: unknown): Promise<T> {
  const c = await freshConnection();
  if (aiUnavailable(c)) throw new BridgeError('AI_UNAVAILABLE', AI_MISSING_TEXT);
  if (c.mode !== 'hosted') throw new BridgeError('NOT_CONNECTED', 'Sign in to CareerAgent (extension Settings → Sign in) to use AI.');
  if (!isConnected(c)) throw unauthenticated();
  const res = await send(`${HOSTED_API}/v1/ai/${op}`, authInit(c, { method: 'POST', body: JSON.stringify(body) }));
  if (!res.ok) throw await failure(c, res);
  return (await res.json()) as T;
}

// Routing: a stored Gemini key (Settings → AI with your own key) sends both operations straight to Google
// (src/lib/gemini.ts) and never to the CareerAgent API; a failure there is shown, never retried through our API.
// With no key, the signed-in account's /v1/ai/* routes answer.

export async function autofillMap(fields: FormField[], platform?: string): Promise<FieldMapping[]> {
  const byok = await getByok();
  if (byok.geminiKey) return gemini.autofillMap(byok, fields);
  const out = await aiCall<{ mappings?: FieldMapping[]; rules?: Array<{ label?: string; key?: string }> }>('autofill-map', { fields, ...(platform ? { platform } : {}) });
  // Rules the API promoted (many users, one answer): kept like AI-learned labels, so those fields cost no AI call.
  if (Array.isArray(out.rules) && out.rules.length) {
    const add: Record<string, string> = {};
    for (const r of out.rules.slice(0, 500)) {
      if (typeof r?.label === 'string' && typeof r?.key === 'string' && isAIMappableKey(r.key)) add[normalizeQuestion(r.label)] = r.key;
    }
    if (Object.keys(add).length) await saveLabelKeys(add).catch(() => {});
  }
  return Array.isArray(out.mappings) ? out.mappings : [];
}

export async function draftAnswer(question: string, job: DraftJob, maxWords?: number): Promise<DraftResult> {
  const byok = await getByok();
  if (byok.geminiKey) return gemini.draftAnswer(byok, question, job, maxWords);
  const out = await aiCall<Partial<DraftResult>>('draft-answer', { question, job, ...(maxWords ? { max_words: Math.min(Math.max(Math.round(maxWords), 10), 150) } : {}) });
  return { answer: String(out.answer ?? ''), grounded: out.grounded === true, notes: String(out.notes ?? '') };
}

/** `mode` is where AI requests go: the user's own key wins over the account. */
export async function aiStatus(): Promise<{ connected: boolean; ai: boolean; mode: AiMode }> {
  const [c, byok] = await Promise.all([freshConnection(), getByok()]);
  const connected = isConnected(c);
  if (byok.geminiKey) return { connected, ai: true, mode: 'byok' };
  return { connected, ai: connected && !aiUnavailable(c), mode: c.mode };
}

// ------------------------------------------------------------------ connecting

/** Bridge set_hosted_token: the dashboard's token for this browser (a signed-in dashboard plus this extension connects it). */
export async function setHostedToken(token: string, expiresAt: string, email?: string): Promise<{ saved: boolean }> {
  if (!token.startsWith(HOSTED_TOKEN_PREFIX) || token.length > 512 || /\s/.test(token)) throw new BridgeError('BAD_PAYLOAD', 'token must be a cae_ extension token');
  if (!(Date.parse(expiresAt) > Date.now())) throw new BridgeError('BAD_PAYLOAD', 'expiresAt must be a future ISO time');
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
export async function hostedTokenState(): Promise<{ mode: Connection['mode']; expiresAt: string | null; manual?: boolean }> {
  const c = await freshConnection();
  return { mode: c.mode, expiresAt: c.mode === 'hosted' && isConnected(c) ? c.expiresAt! : null, ...(c.manual ? { manual: true } : {}) };
}

/** For bridge ping: whether the extension's AI runs on the user's own key (the key itself never crosses the bridge). */
export async function byokState(): Promise<boolean> {
  return !!(await getByok()).geminiKey;
}

export async function disconnect(): Promise<void> {
  await saveConnection({ mode: 'none', manual: true });
}

const REFRESH_WITHIN_MS = 2 * 24 * 60 * 60 * 1000;
let refreshing: Promise<Connection> | null = null;

/**
 * The connection, with its token swapped for a fresh one when it ends within two days (POST /v1/auth/extension-token/refresh,
 * the old token is the credential). The user stays signed in as long as the extension is used once a week. A 401 or an
 * API without the route keeps what is stored; the dashboard re-mints when it is next open.
 */
export async function freshConnection(now = Date.now()): Promise<Connection> {
  const c = await getConnection();
  if (!isConnected(c, now) || Date.parse(c.expiresAt!) - now > REFRESH_WITHIN_MS) return c;
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${HOSTED_API}/v1/auth/extension-token/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.token}` }, body: '{}', credentials: 'omit' });
      if (!res.ok) return c;
      const t = (await res.json()) as { token?: string; expiresAt?: string; email?: string };
      if (!t.token?.startsWith(HOSTED_TOKEN_PREFIX) || !(Date.parse(t.expiresAt ?? '') > now)) return c;
      const next: Connection = { ...c, token: t.token, expiresAt: t.expiresAt, ...(t.email ? { email: t.email } : {}) };
      await saveConnection(next);
      return next;
    } catch {
      return c;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** The signed-in account's primary PDF resume as the autofill attaches it, or null (not signed in, none uploaded, offline). */
export async function hostedResume(): Promise<StoredResume | null> {
  try {
    const c = await freshConnection();
    if (!isConnected(c)) return null;
    const list = await send(`${HOSTED_API}/v1/resumes`, authInit(c));
    if (!list.ok) return null;
    const rows = ((await list.json()) as { resumes?: Array<{ id: string; filename: string; content_type: string; size: number; is_primary: boolean }> }).resumes ?? [];
    const pick = rows.find((r) => r.is_primary && /pdf/i.test(r.content_type)) ?? rows.find((r) => /pdf/i.test(r.content_type));
    if (!pick || pick.size > 5 * 1024 * 1024) return null;
    const tok = await send(`${HOSTED_API}/v1/resumes/${pick.id}/file-token`, authInit(c, { method: 'POST', body: '{}' }));
    if (!tok.ok) return null;
    const file = await send(((await tok.json()) as { url: string }).url, { credentials: 'omit' });
    if (!file.ok) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { name: pick.filename || 'resume.pdf', type: 'application/pdf', size: bytes.length, data: btoa(bin), updatedAt: new Date().toISOString() };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ Queue button (LinkedIn / Naukri)

const PII = /[\w.+-]+@[\w-]+\.[\w.-]+|\+?\d[\d\s().-]{8,}\d/g;

/**
 * Saves the posting or post to the extension pipeline as Saved (the dashboard reads it over the bridge). When the user is
 * signed in and "Share anonymous stats" is on, it is also sent to /v1/jobs (the staging table), with emails and phone
 * numbers removed, so we can match it against the database. A failed send never fails the save.
 */
export async function queueJob(job: BoardJob): Promise<{ saved: true }> {
  const site = new URL(job.url).hostname.includes('naukri') ? 'naukri' : 'linkedin';
  await addApplication({ title: job.title || job.page_title, company: job.company, url: job.url, atsProvider: site, status: 'SAVED', followUpDays: (await getSettings()).followUpDays });
  try {
    const c = await freshConnection();
    if (isConnected(c) && (await getSettings()).shareAnonymousStats) {
      await send(`${HOSTED_API}/v1/jobs`, authInit(c, {
        method: 'POST',
        body: JSON.stringify({ url: job.url, title: job.title || job.page_title, company: job.company, raw_description: job.description.replace(PII, '').slice(0, 20_000) }),
      }));
    }
  } catch {
    /* saved locally; the send is best-effort */
  }
  return { saved: true };
}

/** Whether the posting is already in the pipeline (what the Queue button shows). */
export async function queueState(url: string): Promise<{ done: boolean }> {
  return { done: (await getApplications()).some((a) => a.url === url) };
}

// ------------------------------------------------------------------ field reports

/**
 * Sends the fields autofill could not fill (src/lib/autofill/fieldreport.ts: labels and control attributes, no values).
 * The caller has checked the user's consent; this needs a signed-in account (the API rate-limits per user) and never
 * throws, because a report must not break an autofill.
 */
export async function sendFieldReports(reports: unknown[]): Promise<{ sent: number }> {
  try {
    const c = await freshConnection();
    if (!isConnected(c) || !reports.length) return { sent: 0 };
    const res = await fetch(`${HOSTED_API}/v1/extension/field-reports`, authInit(c, {
      method: 'POST',
      body: JSON.stringify({ reports: reports.slice(0, 50), version: typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : 'dev' }),
    }));
    return { sent: res.ok ? Math.min(reports.length, 50) : 0 };
  } catch {
    return { sent: 0 };
  }
}
