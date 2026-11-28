import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Self-host mode (SELFHOST=1, docs/SELFHOST.md). Loaded by src/config.ts before it reads the environment: it keeps the
 * install's secret and token under SELFHOST_DATA_DIR (default /data) and fills in the env values the hosted API needs
 * from them (IP_SALT, JWT_SECRET, FILE_ENC_KEY, ...), so one `docker compose up` needs no .env. Sync on purpose: it
 * runs at import time.
 */
export const SELFHOST = process.env.SELFHOST === '1';

export const DEFAULT_EXTENSION_ID = 'plkniphjimejobodnkckdjndalimcicp';
export const TOKEN_PREFIX = 'cas_';
const TOKEN_RE = /^cas_[A-Za-z0-9_-]{20,200}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface SelfhostEnv {
  dataDir: string;
  secret: string;
  /** The extension/scripts bearer token; mutable through rotateToken(). */
  token: string;
  tokenFromEnv: boolean;
  password: string;
  allowedHosts: string[];
  extensionId: string;
  telemetry: boolean;
}

export const newToken = () => TOKEN_PREFIX + randomBytes(32).toString('base64url');

/** Reads `<dir>/<name>`, or writes `make()` there (0600) the first time. */
function persisted(dir: string, name: string, make: () => string): string {
  const file = path.join(dir, name);
  try {
    return readFileSync(file, 'utf-8').trim();
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const value = make();
  try {
    writeFileSync(file, value + '\n', { mode: 0o600, flag: 'wx' });
    return value;
  } catch (err: any) {
    if (err?.code === 'EEXIST') return readFileSync(file, 'utf-8').trim(); // another boot won the race
    throw err;
  }
}

/** A named 32-byte key derived from the install secret. */
export const derive = (secret: string, purpose: string) => createHmac('sha256', secret).update(`careeragent-selfhost:${purpose}`).digest();

export function loadSelfhostEnv(env: NodeJS.ProcessEnv = process.env): SelfhostEnv {
  const dataDir = env.SELFHOST_DATA_DIR || '/data';
  const secret = env.SELFHOST_SECRET || persisted(dataDir, 'secret', () => randomBytes(32).toString('hex'));
  if (secret.length < 32) throw new Error('SELFHOST_SECRET must be at least 32 characters (openssl rand -hex 32)');
  const tokenFromEnv = !!env.SELFHOST_TOKEN;
  const token = env.SELFHOST_TOKEN || persisted(dataDir, 'token', newToken);
  if (!TOKEN_RE.test(token)) throw new Error('SELFHOST_TOKEN must look like cas_<at least 20 url-safe characters>');
  const allowedHosts = (env.ALLOWED_HOSTS || 'localhost,127.0.0.1').split(',').map((h) => hostName(h.trim())).filter(Boolean);
  const password = env.SELFHOST_PASSWORD || '';
  // Reachable beyond loopback without a password would hand the whole install to anyone on that network.
  if (!password && allowedHosts.some((h) => !LOOPBACK.has(h))) {
    throw new Error('ALLOWED_HOSTS names a non-loopback host: set SELFHOST_PASSWORD too (docs/SELFHOST.md)');
  }
  return {
    dataDir, secret, token, tokenFromEnv, password, allowedHosts,
    extensionId: env.EXTENSION_ID || DEFAULT_EXTENSION_ID,
    telemetry: (env.TELEMETRY || 'on').toLowerCase() !== 'off',
  };
}

/** `Host` header (or list entry) without its port, lower case: `LocalHost:8080` -> `localhost`, `[::1]:80` -> `[::1]`. */
export function hostName(host: string | undefined): string {
  const m = /^(\[[^\]]*\]|[^:]*)(:\d*)?$/.exec((host || '').trim().toLowerCase());
  return m ? m[1] : '';
}

/** Env defaults derived from the install (never overriding a value the operator set). */
export function derivedEnv(s: SelfhostEnv): Record<string, string> {
  return {
    IP_SALT: derive(s.secret, 'ip-salt').toString('hex'),
    JWT_SECRET: derive(s.secret, 'jwt').toString('hex'),
    FILE_ENC_KEY: derive(s.secret, 'file').toString('base64'),
    STORAGE_DIR: path.join(s.dataDir, 'storage'),
    EXTENSION_ID: s.extensionId,
    // CORS for the extension's preflights; the web UI is same-origin (nginx proxies /v1).
    ALLOWED_ORIGIN: `chrome-extension://${s.extensionId}`,
    // The web's nginx sends the browser's address as X-Real-IP; the api is reachable only through it (not published).
    TRUSTED_IP_HEADER: 'x-real-ip',
    COOKIE_SAMESITE: 'Strict',
    // http://localhost: a Secure cookie would not be stored on a LAN address over plain http.
    COOKIE_SECURE: 'false',
  };
}

export let selfhost: SelfhostEnv | null = null;

/** Called once by src/config.ts. */
export function applySelfhostEnv(): void {
  if (!SELFHOST) return;
  selfhost = loadSelfhostEnv();
  for (const [k, v] of Object.entries(derivedEnv(selfhost))) if (!process.env[k]) process.env[k] = v;
}

/** A new token, written to <dataDir>/token. Not possible when SELFHOST_TOKEN pins it. */
export function rotateToken(s: SelfhostEnv): string {
  const token = newToken();
  writeFileSync(path.join(s.dataDir, 'token'), token + '\n', { mode: 0o600 });
  s.token = token;
  return token;
}
