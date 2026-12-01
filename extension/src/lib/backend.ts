/**
 * Calls to the server behind the active mode (src/lib/mode.ts decides where each goes): the CareerAgent API
 * (https://api.careeragent.fyi) with `Authorization: Bearer cae_…` in cloud mode, the user's own server with
 * `Bearer cas_…` in local mode, or the user's AI provider directly in BYOK mode (src/lib/byok.ts). Background worker
 * and side panel only (reads the tokens). The signed-in dashboard mints the cloud token (POST /v1/auth/extension-token,
 * 7 days) and hands it over the bridge (set_hosted_token, src/lib/bridge.ts); it re-mints while the dashboard is in use. No cookies.
 */
import { HOSTED_API, CAREERAGENT_WEB_URL } from './api';
import { BridgeError } from './messages';
import { isAIMappableKey } from './autofill/canonical';
import { normalizeQuestion } from './answers';
import { saveLabelKeys, getConnection, saveConnection, addApplication, getSettings, getApplications, getModeConfig, getProfile } from './storage';
import { isConnected, aiUnavailable, routeFor, AI_MISSING_TEXT, type Op, type Route, type ModeConfig } from './mode';
import * as byok from './byok';
import { NO_PROFILE, profileReady, type NoteKind, type Tone } from './referral';
import type { Connection, StoredResume } from '../types';
import type { BoardJob, DraftJob, PageToScore, PageScore, FormQuestion, FormAnswer, FieldMapping, FormField, AiMode } from './ai-client';

export { isConnected, aiUnavailable };

/** The dashboard page that signs the user in if needed, mints an extension token and posts it to the extension. */
export const HOSTED_CONNECT_URL = `${CAREERAGENT_WEB_URL}/extension/connect`;
const HOSTED_TOKEN_PREFIX = 'cae_';
type AiOp = 'autofill-map' | 'answer-form' | 'score-page' | 'draft';
type ServerRoute = Extract<Route, { to: 'server' }>;

function authInit(token: string | undefined, init: RequestInit = {}): RequestInit {
  const headers = { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  return { ...init, headers, credentials: 'omit' };
}

/** The mode, and where `op` goes in it. Only cloud mode renews its token on the way (a network call). */
async function resolve(op: Op): Promise<{ cfg: ModeConfig; conn: Connection; route: Route }> {
  const cfg = await getModeConfig();
  const conn = cfg.mode === 'cloud' ? await freshConnection() : await getConnection();
  return { cfg, conn, route: routeFor(op, cfg, conn) };
}

/** The request init for a server route (its token as bearer). */
const asServer = (r: ServerRoute, init?: RequestInit) => authInit(r.token, init);

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new BridgeError('UNREACHABLE', `Can't reach ${new URL(url).host}. ${new URL(url).hostname === 'localhost' || new URL(url).hostname === '127.0.0.1' ? 'Is your CareerAgent server running?' : 'Check your connection and try again.'}`);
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
async function failure(r: ServerRoute, c: Connection, res: Response, flagMissing = true): Promise<BridgeError> {
  const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string; detail?: unknown; scope?: string; resets_at?: string; resetsAt?: string };
  const said = typeof body.error === 'string' ? body.error : typeof body.detail === 'string' ? body.detail : '';
  if (r.mode === 'local') {
    if (res.status === 401 || res.status === 403) return new BridgeError('UNAUTHENTICATED', 'Your local server did not accept the token. Copy a fresh one from its Settings → Self-host and paste it in extension Settings.');
    if (body.code === 'ai_not_configured' || res.status === 503) return new BridgeError('AI_UNAVAILABLE', 'Your local server has no AI provider yet. Add one in its Settings, then try again. Autofill still works.');
    if (res.status === 404) return new BridgeError('AI_UNAVAILABLE', 'Your local server does not have this feature. Update it to the latest version.');
    if (res.status === 429) return new BridgeError('RATE_LIMITED', said || 'Too many AI requests. Wait a minute and try again.');
    return new BridgeError('PROVIDER_ERROR', said || `Your local server could not answer (error ${res.status}). Check its logs.`);
  }
  if (res.status === 401) {
    await saveConnection({ ...c, token: undefined, expiresAt: undefined });
    return unauthenticated();
  }
  if (res.status === 404 && flagMissing) {
    await saveConnection({ ...c, aiMissing: true, aiMissingAt: Date.now() });
    return new BridgeError('AI_UNAVAILABLE', AI_MISSING_TEXT);
  }
  if (body.code === 'ai_limit' || res.status === 402) {
    const text = LIMIT_TEXT[body.scope ?? ''] ?? "You've reached your AI limit.";
    return new BridgeError('AI_LIMIT', `${text}${when(body.resets_at ?? body.resetsAt, res.headers.get('Retry-After'))}`);
  }
  if (body.code === 'ai_paused') return new BridgeError('AI_PAUSED', 'CareerAgent AI is paused for a moment. Try again later; autofill still works.');
  if (res.status === 429) return new BridgeError('RATE_LIMITED', said || 'Too many AI requests. Wait a minute and try again.');
  return new BridgeError('PROVIDER_ERROR', said || (res.status >= 500 ? 'CareerAgent AI is busy or temporarily down on our side. You were not charged. Try again in a minute.' : `CareerAgent could not answer (error ${res.status}). Try again in a minute.`));
}

function unauthenticated(): BridgeError {
  return new BridgeError('UNAUTHENTICATED', 'Your CareerAgent sign-in for the extension has expired. Open careeragent.fyi (or extension Settings → Sign in) to reconnect.');
}

/** Throws the route's refusal as a BridgeError the panel shows as is. */
function refuse(r: Extract<Route, { to: 'none' }>): never {
  throw new BridgeError(r.code, r.reason);
}

async function serverCall<T>(r: ServerRoute, conn: Connection, op: AiOp, body: unknown): Promise<T> {
  const res = await send(`${r.base}/v1/ai/${op}`, asServer(r, { method: 'POST', body: JSON.stringify(body) }));
  if (!res.ok) throw await failure(r, conn, res, op !== 'score-page'); // a missing score route must not switch off autofill's AI
  return (await res.json()) as T;
}

// AI goes to the active mode: the account's or the local server's /v1/ai/* routes, or the user's provider (BYOK).

export async function autofillMap(fields: FormField[], platform?: string): Promise<FieldMapping[]> {
  const { conn, route } = await resolve('autofill-map');
  if (route.to === 'none') refuse(route);
  if (route.to === 'provider') return byok.autofillMap(route.cfg, fields);
  const out = await serverCall<{ mappings?: FieldMapping[]; rules?: Array<{ label?: string; key?: string }> }>(route, conn, 'autofill-map', { fields, ...(platform ? { platform } : {}) });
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

export async function answerForm(questions: FormQuestion[], job: DraftJob): Promise<FormAnswer[]> {
  const { conn, route } = await resolve('answer-form');
  if (route.to === 'none') refuse(route);
  if (route.to === 'provider') return byok.answerForm(route.cfg, questions, job, await getProfile());
  const out = await serverCall<{ answers?: FormAnswer[] }>(route, conn, 'answer-form', { questions, job });
  return Array.isArray(out.answers) ? out.answers.filter((x) => Number.isInteger(x?.n) && typeof x?.a === 'string') : [];
}

/** A referral message or LinkedIn connection note for one job, written from the profile. */
export async function draftNote(kind: NoteKind, job: { title: string; company: string; description?: string }, tone?: Tone): Promise<string> {
  const { conn, route } = await resolve('draft');
  if (route.to === 'none') refuse(route);
  const profile = await getProfile();
  if (!profileReady(profile)) throw new BridgeError('NO_PROFILE', NO_PROFILE);
  if (route.to === 'provider') return byok.draftNote(route.cfg, kind, job, profile, tone);
  // What the hosted routes never see: the resume text, demographics and pay.
  const { resumeText: _t, resumeFileName: _f, gender: _g, veteranStatus: _v, disabilityStatus: _d, currentCtcFixedLpa: _cf, currentCtcVariableLpa: _cv, expectedCtcLpa: _ce, ...safe } = profile as unknown as Record<string, unknown>;
  const out = await serverCall<{ text?: string }>(route, conn, 'draft', { kind, job: { title: job.title.slice(0, 300), company: job.company.slice(0, 200), ...(job.description ? { description: job.description.slice(0, 8000) } : {}) }, profile: safe, ...(tone ? { tone } : {}) });
  return String(out.text ?? '').trim();
}

export async function scorePage(page: PageToScore, check: boolean): Promise<PageScore> {
  const { conn, route } = await resolve('score-page');
  if (route.to === 'none') refuse(route);
  if (route.to === 'provider') throw new BridgeError('NOT_SUPPORTED', 'Fit scores need the CareerAgent job index.');
  const body = { url: page.url, title: page.title, company: page.company, ...(page.location ? { location: page.location } : {}), ...(check ? { check: true } : { description: page.description }) };
  return serverCall<PageScore>(route, conn, 'score-page', body);
}

export interface AiUsage { plan: string; used: number; total: number; bonus: number; resetsAt?: string; byFeature: Array<[string, number]> }

const FEATURE_NAMES: Record<string, string> = { ai_evaluate: 'Job evaluations', ai_drafts: 'Cover letters', ai_tailor: 'Tailored resumes', ai_resume_import: 'Resume imports', autofill_map: 'Autofill', draft_answer: 'Answers to form questions' };
/** Per-feature counts for this month, merged under one name where two features share it. */
function feature(by: Record<string, number> = {}): Array<[string, number]> {
  const out = new Map<string, number>();
  for (const [k, n] of Object.entries(by)) if (FEATURE_NAMES[k] && n > 0) out.set(FEATURE_NAMES[k], (out.get(FEATURE_NAMES[k]) ?? 0) + n);
  return [...out];
}

/** This month's AI credits for the signed-in account (GET /v1/ai/usage); null when signed out or unreachable. */
export async function aiUsage(): Promise<AiUsage | null> {
  const { route } = await resolve('usage');
  if (route.to !== 'server') return null;
  try {
    const res = await fetch(`${route.base}/v1/ai/usage`, asServer(route));
    if (!res.ok) return null;
    const j = (await res.json()) as { plan?: string; by_feature?: Record<string, number>; monthly_credits?: { used?: number; total?: number; bonus?: number; resets_at?: string } };
    const m = j.monthly_credits;
    return m && typeof m.total === 'number' ? { plan: j.plan ?? 'free', used: m.used ?? 0, total: m.total, bonus: m.bonus ?? 0, resetsAt: m.resets_at, byFeature: feature(j.by_feature) } : null;
  } catch {
    return null;
  }
}

/** What autofill needs to know: is AI usable in the active mode. `mode` is the cloud sign-in state, or the other modes' name. */
export async function aiStatus(): Promise<{ connected: boolean; ai: boolean; mode: AiMode }> {
  const cfg = await getModeConfig();
  const c = cfg.mode === 'cloud' ? await freshConnection() : await getConnection();
  if (cfg.mode !== 'cloud') {
    const ready = routeFor('autofill-map', cfg, c).to !== 'none';
    return { connected: ready, ai: ready, mode: cfg.mode };
  }
  const connected = isConnected(c);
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

export type AccountResume = { id: string; filename: string; content_type: string; size: number; is_primary: boolean };

/** The signed-in account's PDF resumes (what autofill can attach), or [] (not signed in, none, offline). */
export async function accountResumes(): Promise<AccountResume[]> {
  try {
    const { route } = await resolve('resumes');
    if (route.to !== 'server') return [];
    const list = await send(`${route.base}/v1/resumes`, asServer(route));
    if (!list.ok) return [];
    return (((await list.json()) as { resumes?: AccountResume[] }).resumes ?? []).filter((r) => /pdf/i.test(r.content_type));
  } catch {
    return [];
  }
}

/** An account PDF resume as the autofill attaches it: the chosen id, else the primary, else the first; null when none. */
export async function hostedResume(id?: string | null): Promise<StoredResume | null> {
  try {
    const { route } = await resolve('resumes');
    if (route.to !== 'server') return null;
    const rows = await accountResumes();
    const pick = rows.find((r) => r.id === id) ?? rows.find((r) => r.is_primary) ?? rows[0];
    if (!pick || pick.size > 5 * 1024 * 1024) return null;
    const tok = await send(`${route.base}/v1/resumes/${pick.id}/file-token`, asServer(route, { method: 'POST', body: '{}' }));
    if (!tok.ok) return null;
    // The signed link is fetched as it is; a local server may hand back a path on itself.
    const file = await send(new URL(((await tok.json()) as { url: string }).url, route.base).href, { credentials: 'omit' });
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

/** Saves the posting or post to the extension pipeline as Saved, which the dashboard reads over the bridge. Nothing is sent. */
export async function queueJob(job: BoardJob): Promise<{ saved: true }> {
  const site = new URL(job.url).hostname.includes('naukri') ? 'naukri' : 'linkedin';
  await addApplication({ title: job.title || job.page_title, company: job.company, url: job.url, atsProvider: site, status: 'SAVED', notes: job.description.slice(0, 5000), followUpDays: (await getSettings()).followUpDays });
  return { saved: true };
}

/** Whether the posting is already in the pipeline (what the Queue button shows). */
export async function queueState(url: string): Promise<{ done: boolean }> {
  return { done: (await getApplications()).some((a) => a.url === url) };
}

// ------------------------------------------------------------------ field reports

/**
 * Sends the fields autofill could not fill (src/lib/autofill/fieldreport.ts: labels and control attributes, no values).
 * The caller has checked the user's consent; this needs a signed-in CareerAgent account (the API rate-limits per user), so
 * it sends nothing in local and BYOK modes, and never throws, because a report must not break an autofill.
 */
export async function sendFieldReports(reports: unknown[]): Promise<{ sent: number }> {
  try {
    const { route } = await resolve('field-reports');
    if (route.to !== 'server' || !reports.length) return { sent: 0 };
    const res = await fetch(`${route.base}/v1/extension/field-reports`, asServer(route, {
      method: 'POST',
      body: JSON.stringify({ reports: reports.slice(0, 50), version: typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : 'dev' }),
    }));
    return { sent: res.ok ? Math.min(reports.length, 50) : 0 };
  } catch {
    return { sent: 0 };
  }
}
