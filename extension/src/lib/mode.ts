/**
 * The one place that knows which mode the extension is in and where each call goes.
 *
 *   cloud  today's behaviour: the CareerAgent account (api.careeragent.fyi, `cae_` token from the dashboard).
 *   local  a CareerAgent server the user runs (default http://localhost:8080), `cas_` token pasted from its Settings.
 *          Same /v1 routes as cloud, `Authorization: Bearer cas_...`.
 *   byok   no server: the user's own provider key (Gemini, OpenAI-compatible incl. the CLI bridge, Anthropic), called
 *          straight from the service worker. No job index, no server-side scoring, no account resumes.
 *
 * Nothing here touches the network or chrome.* except the permission helpers at the bottom, so routing is unit-tested
 * without a browser. Keys and tokens live in chrome.storage.local only (storage.ts) and never leave it except as the
 * Authorization / provider header of a call the user's mode sends.
 */
import { HOSTED_API } from './api';
import { PROVIDER_ORIGINS } from './hosts';
import type { Connection } from '../types';

export type Mode = 'cloud' | 'local' | 'byok';
export type ByokKind = 'gemini' | 'openai_compat' | 'anthropic';
export const MODES: readonly Mode[] = ['cloud', 'local', 'byok'];
export const BYOK_KINDS: readonly ByokKind[] = ['gemini', 'openai_compat', 'anthropic'];

export const DEFAULT_LOCAL_URL = 'http://localhost:8080';
/** The host CLI bridge (Claude Code / Gemini CLI / Codex subscriptions) is an OpenAI-compatible endpoint. */
export const BRIDGE_URL = 'http://localhost:8765/v1';
export const LOCAL_TOKEN_PREFIX = 'cas_';

export interface LocalConfig { baseUrl: string; token: string }
export interface ByokConfig { kind: ByokKind; apiKey: string; model: string; baseUrl: string }
export interface ModeConfig { mode: Mode; local: LocalConfig; byok: ByokConfig }

/** Provider defaults: where it lives, what to call by default, what the base URL field should say. */
export const PROVIDERS: Record<ByokKind, { label: string; baseUrl: string; model: string; keyHint: string; keyUrl?: string; keyOptional?: boolean }> = {
  gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-flash-latest', keyHint: 'AIza…', keyUrl: 'https://aistudio.google.com/apikey' },
  anthropic: { label: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-5-5', keyHint: 'sk-ant-…', keyUrl: 'https://console.anthropic.com/settings/keys' },
  openai_compat: { label: 'OpenAI-compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini', keyHint: 'sk-… (blank for Ollama)', keyUrl: 'https://platform.openai.com/api-keys', keyOptional: true },
};

/**
 * What the Provider dropdown offers. Every preset is one of the three kinds above plus a base URL and a default model,
 * so nothing new is stored: `presetOf` works the preset out from the saved config.
 */
export type PresetId = 'gemini' | 'anthropic' | 'openai' | 'openrouter' | 'groq' | 'ollama' | 'lmstudio' | 'bridge' | 'custom';
export interface Preset { id: PresetId; label: string; kind: ByokKind; baseUrl: string; model: string; keyHint: string; keyUrl?: string; keyOptional?: boolean }
export const PRESETS: readonly Preset[] = [
  { id: 'gemini', label: 'Google Gemini', kind: 'gemini', baseUrl: PROVIDERS.gemini.baseUrl, model: PROVIDERS.gemini.model, keyHint: 'AIza…', keyUrl: PROVIDERS.gemini.keyUrl },
  { id: 'anthropic', label: 'Anthropic Claude', kind: 'anthropic', baseUrl: PROVIDERS.anthropic.baseUrl, model: PROVIDERS.anthropic.model, keyHint: 'sk-ant-…', keyUrl: PROVIDERS.anthropic.keyUrl },
  { id: 'openai', label: 'OpenAI', kind: 'openai_compat', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini', keyHint: 'sk-…', keyUrl: 'https://platform.openai.com/api-keys' },
  { id: 'openrouter', label: 'OpenRouter', kind: 'openai_compat', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-5-mini', keyHint: 'sk-or-…', keyUrl: 'https://openrouter.ai/keys' },
  { id: 'groq', label: 'Groq', kind: 'openai_compat', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyHint: 'gsk_…', keyUrl: 'https://console.groq.com/keys' },
  { id: 'ollama', label: 'Ollama (local)', kind: 'openai_compat', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', keyHint: 'not needed', keyOptional: true },
  { id: 'lmstudio', label: 'LM Studio (local)', kind: 'openai_compat', baseUrl: 'http://localhost:1234/v1', model: 'local-model', keyHint: 'not needed', keyOptional: true },
  { id: 'bridge', label: 'CLI bridge (Claude Code, Antigravity)', kind: 'openai_compat', baseUrl: BRIDGE_URL, model: 'claude-cli', keyHint: 'cab_… (the bridge token)' },
  { id: 'custom', label: 'Other (OpenAI-compatible)', kind: 'openai_compat', baseUrl: '', model: '', keyHint: 'sk-…', keyOptional: true },
];
export const presetById = (id: PresetId): Preset => PRESETS.find((p) => p.id === id)!;
/** Which preset a saved config is: same kind and same address; anything else OpenAI-compatible is "Other". */
export function presetOf(c: ByokConfig): Preset {
  const typed = c.baseUrl.trim();
  const base = typed ? normalizeBase(typed) : PROVIDERS[c.kind].baseUrl;
  return PRESETS.find((p) => p.id !== 'custom' && p.kind === c.kind && p.baseUrl === base) ?? presetById('custom');
}

export const DEFAULT_MODE_CONFIG: ModeConfig = {
  mode: 'cloud',
  local: { baseUrl: DEFAULT_LOCAL_URL, token: '' },
  byok: { kind: 'gemini', apiKey: '', model: PROVIDERS.gemini.model, baseUrl: '' },
};

// ------------------------------------------------------------------ validation (also the storage read path)

const isLoopback = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';

/** `http(s)://host[:port][/prefix]` without a trailing slash, or null. Credentials, query and fragment are dropped. */
export function normalizeBase(input: unknown, max = 300): string | null {
  if (typeof input !== 'string' || !input.trim() || input.length > max) return null;
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  // Plain http is for this machine only: a key or token must not cross a network in the clear.
  if (u.protocol === 'http:' && !isLoopback(u.hostname)) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export const validToken = (t: unknown): t is string => typeof t === 'string' && t.startsWith(LOCAL_TOKEN_PREFIX) && t.length <= 512 && !/\s/.test(t);

/** Whatever storage holds (older builds, a hand-edited store) becomes a valid config. Unknown input never throws. */
export function sanitizeModeConfig(raw: unknown): ModeConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { mode?: unknown; local?: Partial<Record<keyof LocalConfig, unknown>>; byok?: Partial<Record<keyof ByokConfig, unknown>> };
  const kind = BYOK_KINDS.includes(r.byok?.kind as ByokKind) ? (r.byok!.kind as ByokKind) : DEFAULT_MODE_CONFIG.byok.kind;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return {
    mode: MODES.includes(r.mode as Mode) ? (r.mode as Mode) : 'cloud',
    local: { baseUrl: normalizeBase(r.local?.baseUrl) ?? DEFAULT_LOCAL_URL, token: validToken(r.local?.token) ? (r.local!.token as string) : '' },
    byok: {
      kind,
      apiKey: str(r.byok?.apiKey, 512).replace(/\s/g, ''),
      model: /^[A-Za-z0-9._:/@+-]{1,128}$/.test(str(r.byok?.model, 128)) ? str(r.byok?.model, 128) : PROVIDERS[kind].model,
      baseUrl: normalizeBase(r.byok?.baseUrl) ?? '',
    },
  };
}

/** The base URL a BYOK call uses: the user's override, else the provider's own. */
export const providerBase = (c: ByokConfig): string => normalizeBase(c.baseUrl) ?? PROVIDERS[c.kind].baseUrl;

/** Whether the BYOK settings are complete enough to call. A key is required except for local OpenAI-compatible servers. */
export function byokReady(c: ByokConfig): boolean {
  if (!c.model) return false;
  if (c.apiKey) return true;
  return c.kind === 'openai_compat' && isLoopback(new URL(providerBase(c)).hostname);
}

// ------------------------------------------------------------------ routing

export type Op = 'autofill-map' | 'answer-form' | 'score-page' | 'draft' | 'usage' | 'resumes' | 'field-reports' | 'stats';
export type NoRouteCode = 'NOT_CONNECTED' | 'UNAUTHENTICATED' | 'AI_UNAVAILABLE' | 'NOT_SUPPORTED';

export type Route =
  /** An HTTP API: the hosted one (cloud, and stats in every mode) or the user's local server. */
  | { to: 'server'; mode: 'cloud' | 'local'; base: string; token?: string }
  /** The user's AI provider, called directly. */
  | { to: 'provider'; cfg: ByokConfig }
  /** This call is not available in this mode; `reason` is shown as is. */
  | { to: 'none'; code: NoRouteCode; reason: string };

export const AI_MISSING_TEXT = "CareerAgent AI form help isn't available right now. Autofill still works.";
const AI_RETRY_MS = 10 * 60 * 1000;

/** Signed in: a hosted token that has not expired. */
export function isConnected(c: Connection, now = Date.now()): boolean {
  return c.mode === 'hosted' && !!c.token && Date.parse(c.expiresAt ?? '') > now;
}
/** The API said 404 for an AI route recently. Not forever: a deploy that adds the route fixes it without a sign-in. */
export function aiUnavailable(c: Connection, now = Date.now()): boolean {
  return !!c.aiMissing && now - (c.aiMissingAt ?? 0) < AI_RETRY_MS;
}

const BYOK_HIDDEN: Partial<Record<Op, string>> = {
  'score-page': 'Fit scores need the CareerAgent job index, which is not available in the own-key mode.',
  usage: 'Own-key mode has no credits to show.',
  resumes: 'Own-key mode has no account: resumes come from this browser.',
  'field-reports': 'Own-key mode sends nothing to CareerAgent.',
};

/**
 * Where `op` goes in the active mode. Pure: callers load the config and the (fresh) cloud connection and pass them in.
 * `stats` ignores the mode on purpose: the anonymous stats always go to the hosted API, never to a local server.
 */
export function routeFor(op: Op, cfg: ModeConfig, conn: Connection, now = Date.now()): Route {
  if (op === 'stats') return { to: 'server', mode: 'cloud', base: HOSTED_API };
  if (cfg.mode === 'byok') {
    const hidden = BYOK_HIDDEN[op];
    if (hidden) return { to: 'none', code: 'NOT_SUPPORTED', reason: hidden };
    if (!byokReady(cfg.byok)) return { to: 'none', code: 'NOT_CONNECTED', reason: 'Add your AI provider key in Settings to use AI.' };
    return { to: 'provider', cfg: cfg.byok };
  }
  if (cfg.mode === 'local') {
    if (op === 'usage') return { to: 'none', code: 'NOT_SUPPORTED', reason: 'A local server has no credits.' };
    if (op === 'field-reports') return { to: 'none', code: 'NOT_SUPPORTED', reason: 'Field reports go to the hosted service only.' };
    if (!cfg.local.token) return { to: 'none', code: 'NOT_CONNECTED', reason: 'Paste your local server token in Settings (Settings → Self-host in the CareerAgent web app).' };
    return { to: 'server', mode: 'local', base: cfg.local.baseUrl, token: cfg.local.token };
  }
  // cloud, unchanged
  if (op !== 'resumes' && op !== 'usage' && op !== 'field-reports' && aiUnavailable(conn, now)) return { to: 'none', code: 'AI_UNAVAILABLE', reason: AI_MISSING_TEXT };
  if (conn.mode !== 'hosted') return { to: 'none', code: 'NOT_CONNECTED', reason: 'Sign in to CareerAgent (extension Settings → Sign in) to use AI.' };
  if (!isConnected(conn, now)) return { to: 'none', code: 'UNAUTHENTICATED', reason: 'Your CareerAgent sign-in for the extension has expired. Open careeragent.fyi (or extension Settings → Sign in) to reconnect.' };
  return { to: 'server', mode: 'cloud', base: HOSTED_API, token: conn.token };
}

/** What the panel shows and hides in this mode. */
export interface ModeView {
  mode: Mode;
  /** Short status for the header chip. */
  label: string;
  /** The account, server or provider is set up: autofill's "needs sign-in" gate is open. */
  configured: boolean;
  /** AI buttons (draft answers, field mapping) show. */
  ai: boolean;
  /** The fit score card shows. */
  score: boolean;
  /** Account resumes (server-side PDFs) can be attached. */
  accountResumes: boolean;
  /** Who is signed in (cloud email), for display. */
  who: string | null;
  /** Autofill is refused until the user signs in (cloud only: its resume and answers come from the account). */
  autofillNeedsAccount: boolean;
}

export function viewOf(cfg: ModeConfig, conn: Connection, now = Date.now()): ModeView {
  if (cfg.mode === 'byok') {
    const ok = byokReady(cfg.byok);
    return { mode: 'byok', label: ok ? 'Own key' : 'Add key', configured: ok, ai: ok, score: false, accountResumes: false, who: null, autofillNeedsAccount: false };
  }
  if (cfg.mode === 'local') {
    const ok = !!cfg.local.token;
    return { mode: 'local', label: ok ? 'Local' : 'Add token', configured: ok, ai: ok, score: ok, accountResumes: ok, who: null, autofillNeedsAccount: false };
  }
  const ok = isConnected(conn, now);
  return { mode: 'cloud', label: ok ? 'Connected' : 'Not connected', configured: ok, ai: ok && !aiUnavailable(conn, now), score: ok, accountResumes: ok, who: ok ? conn.email || 'your account' : null, autofillNeedsAccount: true };
}

// ------------------------------------------------------------------ permissions

/** The origin patterns a mode needs host access to: the local server, or the provider. Cloud needs none beyond install. */
export function originsFor(cfg: ModeConfig): string[] {
  // Match patterns ignore the port, so `http://localhost/*` covers :8080 and :8765 alike.
  const of = (base: string) => `${new URL(base).protocol}//${new URL(base).hostname}/*`;
  if (cfg.mode === 'local') return [of(cfg.local.baseUrl)];
  if (cfg.mode === 'byok') return [of(providerBase(cfg.byok))];
  return [];
}

/**
 * Whether the extension's CSP lets its pages and worker open a connection to `base` (hosts.ts is the manifest's
 * connect-src). The CSP cannot change at run time, so a base outside it fails with an opaque network error: say so first.
 */
export function connectAllowed(base: string, csp?: string): boolean {
  const declared = typeof chrome !== 'undefined' ? chrome.runtime?.getManifest?.()?.content_security_policy : undefined;
  const policy = csp ?? (typeof declared === 'string' ? declared : declared?.extension_pages);
  if (typeof policy !== 'string') return true; // no manifest (tests): nothing to check against
  const src = /(?:^|;)\s*connect-src\s+([^;]*)/.exec(policy)?.[1]?.split(/\s+/) ?? [];
  const u = new URL(base);
  return src.some((s) => {
    const m = /^(https?):\/\/([^:/]+)(?::(\*|\d+))?$/.exec(s);
    return !!m && m[1] + ':' === u.protocol && m[2] === u.hostname && (m[3] === '*' || (m[3] ?? '') === u.port);
  });
}

/** Hosts a mode can use, for the "not allowed" message. */
export const KNOWN_PROVIDER_HOSTS = PROVIDER_ORIGINS.map((o) => new URL(o).hostname);

interface PermissionsApi {
  contains(p: { origins: string[] }): Promise<boolean>;
  request(p: { origins: string[] }): Promise<boolean>;
}
const permissionsApi = (): PermissionsApi | undefined => (typeof chrome !== 'undefined' ? (chrome.permissions as PermissionsApi | undefined) : undefined);

/**
 * Asks the browser for host access to the local server or the provider, at the moment the user picks the mode (call
 * it from the click handler: Chrome only shows the prompt for a user gesture). Chrome grants these without a prompt
 * today, because the manifest already holds `http://*` and `https://*`; Firefox treats host permissions as optional
 * and prompts. Resolves true when access is held. Never throws.
 */
export async function requestOrigins(cfg: ModeConfig, api: PermissionsApi | undefined = permissionsApi()): Promise<boolean> {
  const origins = originsFor(cfg);
  if (!origins.length) return true;
  if (!api) return true; // no permissions API (tests, old browsers): the manifest grant applies
  try {
    if (await api.contains({ origins })) return true;
    return await api.request({ origins });
  } catch {
    return false;
  }
}
