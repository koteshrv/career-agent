import type { CandidateProfile } from '../types/profile';
import type { TrackedApplication } from '../types/tracker';
import { track } from './track.ts';

/**
 * Bridge to the companion extension over chrome.runtime.sendMessage(extensionId, ...).
 * Chrome exposes chrome.runtime on this page only because the extension lists careeragent.fyi
 * in externally_connectable; no content script and no window.postMessage are involved, so
 * other scripts and other sites cannot observe or forge these messages.
 */
export type BridgeRequest =
  | { action: 'ping' }
  | { action: 'set_hosted_token'; payload: { token: string; expiresAt: string; email?: string } }
  | { action: 'clear_hosted_token' }
  | { action: 'get_state' }
  | { action: 'save_profile'; payload: CandidateProfile }
  | { action: 'upsert_application'; payload: TrackedApplication }
  | { action: 'delete_application'; payload: { id: string } }
  | { action: 'save_resume'; payload: { name: string; type: string; data: string } }
  | { action: 'get_resume_meta' }
  | { action: 'list_resumes' }
  | { action: 'add_resume'; payload: { name: string; kind: ResumeKind; data?: string; text?: string } }
  | { action: 'get_resume'; payload: { id: string } }
  | { action: 'delete_resume'; payload: { id: string } }
  | { action: 'set_upload_resume'; payload: { id: string } }
  | { action: 'export_data' }
  | { action: 'import_data'; payload: { bundle: unknown; mode: 'replace' | 'merge' } };

export type ResumeKind = 'pdf' | 'tex' | 'md' | 'txt';
export interface ResumeMeta {
  id: string;
  name: string;
  kind: ResumeKind;
  size: number;
  updatedAt: string;
  forUploads: boolean;
}
export function resumeKindOf(file: File): ResumeKind | null {
  const ext = file.name.toLowerCase().split('.').pop();
  if (file.type === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (ext === 'tex') return 'tex';
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'txt' || file.type === 'text/plain') return 'txt';
  return null;
}

export type MaterialKind = 'resume' | 'cover_letter' | 'cold_email' | 'referral';

export interface ResumeFilters {
  roles: string;
  keywords: string;
  excludes: string;
  location: string;
}

export interface ResumeImport {
  /** currentCtcLpa and targetRoles come from the server import only; the full profile keeps them elsewhere. */
  profile: Partial<CandidateProfile> & { currentCtcLpa?: number | null; targetRoles?: string[] };
  filters: ResumeFilters;
}

export interface ExtensionState {
  profile: CandidateProfile;
  applications: TrackedApplication[];
  /** id -> when the job was deleted in the extension (absent in older builds). */
  deleted?: Record<string, number>;
}

/** Developers only, set by hand in devtools: localStorage careeragent_extension_id points at a build signed with another key. */
const EXTENSION_ID_KEY = 'careeragent_extension_id';

/** The released extension's id, pinned by the public key in its manifest; the same for unpacked and Web Store installs. */
export const RELEASED_EXTENSION_ID = 'flinemhgajjplodcfjnplecffnilcnoi';

/** The id GET /v1/config names (usePublicConfig sets it); until it answers, the built-in one. */
let configuredId: string | null = null;
export function setConfiguredExtensionId(id: string): void {
  if (/^[a-p]{32}$/.test(id)) configuredId = id;
}

export function getExtensionId(): string {
  let override: string | null = null;
  try {
    override = localStorage.getItem(EXTENSION_ID_KEY);
  } catch { /* storage blocked */ }
  return override || configuredId || import.meta.env?.VITE_EXTENSION_ID || RELEASED_EXTENSION_ID;
}

type ChromeRuntime = {
  sendMessage: (extensionId: string, message: unknown, callback: (response: unknown) => void) => void;
  lastError?: { message?: string };
};

export function isExtensionApiAvailable(): boolean {
  return Boolean((globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime?.sendMessage);
}

/** The id of an unpacked/dev build (the manifest's pinned key); the Web Store build has its own. Either may be what is installed. */
export const DEV_EXTENSION_ID = 'plkniphjimejobodnkckdjndalimcicp';
let answeringId: string | null = null;
const DEV_ID_OPT_IN_KEY = 'careeragent_try_dev_extension';
/** The dev build's id is tried only in `vite dev` or when localStorage `careeragent_try_dev_extension` is '1'. */
function tryDevId(): boolean {
  if (import.meta.env?.DEV) return true;
  try { return localStorage.getItem(DEV_ID_OPT_IN_KEY) === '1'; } catch { return false; }
}

function sendTo<T>(runtime: ChromeRuntime, extensionId: string, request: BridgeRequest, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('EXTENSION_TIMEOUT')), timeoutMs);
    try {
      runtime.sendMessage(extensionId, request, (response: unknown) => {
        clearTimeout(timer);
        if (runtime.lastError || response === undefined) {
          return reject(new Error('EXTENSION_NOT_INSTALLED'));
        }
        const res = response as { data?: T; error?: string };
        if (res.error) return reject(new Error(res.error));
        resolve(res.data as T);
      });
    } catch {
      clearTimeout(timer);
      reject(new Error('EXTENSION_NOT_INSTALLED'));
    }
  });
}

/** Tries the id that answered last, then the configured one, then (dev only) the dev build's: whichever is installed is used. */
export async function sendExtensionMessage<T = unknown>(request: BridgeRequest, timeoutMs = 15_000): Promise<T> {
  const runtime = (globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime;
  if (!runtime?.sendMessage) throw new Error('EXTENSION_NOT_INSTALLED');
  const ids = [...new Set([answeringId, getExtensionId(), tryDevId() ? DEV_EXTENSION_ID : null].filter((x): x is string => Boolean(x)))];
  let last: unknown = new Error('EXTENSION_NOT_INSTALLED');
  for (const id of ids) {
    try {
      const out = await sendTo<T>(runtime, id, request, timeoutMs);
      answeringId = id;
      return out;
    } catch (e) {
      last = e;
      if ((e as Error).message !== 'EXTENSION_NOT_INSTALLED') throw e; // it answered, with an error
    }
  }
  throw last;
}

/** Where the extension stands with careeragent.fyi (ping's `hosted`): expiresAt is null when it holds no live token. */
export interface HostedState {
  mode: 'none' | 'hosted' | 'selfhost';
  expiresAt: string | null;
  /** The user signed out inside the extension: it is not reconnected on its own. */
  manual?: boolean;
}

/**
 * The Chrome Web Store link, for when GET /v1/config has none (useExtensionInstallUrl prefers the API's).
 */
export const EXTENSION_STORE_URL = 'https://chromewebstore.google.com/detail/flinemhgajjplodcfjnplecffnilcnoi';
export const EXTENSION_INSTALL_URL: string = import.meta.env?.VITE_EXTENSION_STORE_URL || EXTENSION_STORE_URL;

/** null when the extension does not answer. An extension older than set_hosted_token has no `hosted` and reads as 'none'. */
export async function getHostedState(): Promise<HostedState | null> {
  try {
    const res = await sendExtensionMessage<{ status: string; hosted?: HostedState }>({ action: 'ping' }, 1500);
    return res?.status === 'ok' ? res.hosted ?? { mode: 'none', expiresAt: null } : null;
  } catch {
    return null;
  }
}

export const RENEW_WITHIN_MS = 24 * 60 * 60 * 1000;

/**
 * Connect or re-mint without a click: when the extension has no live token (fresh install, expired, signed out on the
 * site earlier), or one that ends within a day. Not when the user signed out inside the extension, or it is set to a
 * self-hosted server.
 */
export function needsRenewal(h: HostedState | null, now = Date.now()): boolean {
  if (!h || h.mode === 'selfhost' || h.manual) return false;
  if (h.mode === 'none') return true;
  const left = h.expiresAt ? Date.parse(h.expiresAt) - now : NaN;
  return !(left > RENEW_WITHIN_MS);
}

export function setHostedTokenRequest(t: { token: string; expiresAt: string }, email?: string): BridgeRequest {
  return { action: 'set_hosted_token', payload: { token: t.token, expiresAt: t.expiresAt, ...(email ? { email } : {}) } };
}

/** true when the extension kept the token, false when it is set to a self-hosted server. */
export async function sendHostedToken(t: { token: string; expiresAt: string }, email?: string): Promise<boolean> {
  const res = await sendExtensionMessage<{ saved?: boolean }>(setHostedTokenRequest(t, email), 5000);
  return res?.saved === true;
}

/** Sign-out: the extension forgets the hosted token. Nothing to do when it is not installed. */
export function clearHostedToken(): Promise<void> {
  return sendExtensionMessage({ action: 'clear_hosted_token' }, 3000).then(() => undefined, () => undefined);
}

/** Fired when the extension's connection may have changed (the account hook connected it); Settings re-reads it. */
export const EXTENSION_STATE_EVENT = 'careeragent_extension_state';

export async function pingExtension(): Promise<boolean> {
  try {
    const res = await sendExtensionMessage<{ status: string; version?: string }>({ action: 'ping' }, 1500);
    if (res?.status === 'ok') markExtensionSeen(res.version);
    return res?.status === 'ok';
  } catch {
    return false;
  }
}

const SEEN_KEY = 'careeragent_ext_seen';
let seen = false;
/**
 * `extension_seen` once per browser session (a sessionStorage flag, no id) the first time the extension answers; `version` only when it reports one.
 * Privacy as everywhere in track.ts: no account data, nothing the extension holds beyond its version.
 */
export function markExtensionSeen(version?: unknown): void {
  if (seen) return;
  seen = true;
  try {
    if (sessionStorage.getItem(SEEN_KEY)) return;
    sessionStorage.setItem(SEEN_KEY, '1');
  } catch { /* storage blocked: once per page load */ }
  track('extension_seen', typeof version === 'string' ? { version } : undefined);
}
export const resetExtensionSeenForTest = () => { seen = false; };

/**
 * Applications the extension saved since the last sync: an APPLIED one is `extension_apply`, one with a detected form platform is `extension_autofill`.
 * Only the platform name (greenhouse, lever, ...) goes out, never the company, title or URL. The web only learns of these when it syncs with the extension.
 */
export function trackExtensionApplications(apps: Pick<TrackedApplication, 'status' | 'atsProvider'>[]): void {
  for (const a of apps) {
    const props = a.atsProvider ? { ats: a.atsProvider } : undefined;
    if (a.status === 'APPLIED') track('extension_apply', props);
    if (a.atsProvider) track('extension_autofill', props);
  }
}

/**
 * Helper to convert a File object to a Base64 string for IPC transfer
 */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => {
      const result = reader.result as string;
      // Strip the data:application/pdf;base64, prefix
      const base64 = result.split(',')[1] || result;
      resolve(base64);
    };
    reader.onerror = (error) => reject(error);
  });
}
