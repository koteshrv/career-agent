import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { pool } from '../db';
import { endpointOrigin, type AiConfig, type AiConfigHooks, type AiKind } from '../ai';
import { derive, selfhost } from './env';

/**
 * selfhost_state (migration 0093): one JSON value per key. Keys: `install_id` (uuid string), `schema_ready` (true once
 * the api has migrated; the crawler waits for it), `schedule` ({every_hours}), `ai` ({kind, base_url, model, key_enc}),
 * `telemetry_last_sent` (ISO time), optional `presets` ([{id, label, description, board_count}]) and `crawl_progress` (live run state, see progress.ts), both written by the crawler.
 */
export async function getState<T>(key: string): Promise<T | null> {
  const { rows } = await pool.query('SELECT value FROM selfhost_state WHERE key = $1', [key]);
  return rows[0] ? (rows[0].value as T) : null;
}
export async function setState(key: string, value: unknown): Promise<void> {
  await pool.query(
    'INSERT INTO selfhost_state (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [key, JSON.stringify(value)]
  );
}

// AES-256-GCM under a key derived from SELFHOST_SECRET; `aad` binds a sealed value to its use. iv | tag | ciphertext.
export function seal(plain: string, secret: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', derive(secret, 'state'), iv).setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain, 'utf-8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function unseal(sealed: string, secret: string, aad: string): string {
  const blob = Buffer.from(sealed, 'base64');
  const d = createDecipheriv('aes-256-gcm', derive(secret, 'state'), blob.subarray(0, 12)).setAAD(Buffer.from(aad));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString('utf-8');
}

// The key is sealed for one kind and endpoint origin: a row whose kind or base_url was changed behind the API's back
// (any database writer) no longer decrypts, and reads as no key (security review M1).
const aiAad = (kind: AiKind, base_url?: string | null) => `selfhost_state:ai:api_key:${kind}|${endpointOrigin(base_url)}`;
interface StoredAi { kind: AiKind; base_url: string | null; model: string; key_enc: string | null }

/**
 * The AI config hooks src/ai uses (setAiConfigHooks, called by installSelfhost): selfhost_state key `ai`, the api key
 * sealed with SELFHOST_SECRET. A key that no longer decrypts (a new secret) reads as no key.
 */
export const aiConfigHooks: AiConfigHooks = {
  async loadConfig(): Promise<AiConfig | null> {
    const s = await getState<StoredAi>('ai');
    if (!s) return null;
    let api_key: string | undefined;
    try { api_key = s.key_enc && selfhost ? unseal(s.key_enc, selfhost.secret, aiAad(s.kind, s.base_url)) : undefined; } catch { api_key = undefined; }
    return { kind: s.kind, model: s.model, ...(s.base_url ? { base_url: s.base_url } : {}), ...(api_key ? { api_key } : {}) };
  },
  async saveConfig(cfg: AiConfig): Promise<void> {
    if (!selfhost) throw new Error('self-host mode is off');
    const key_enc = cfg.api_key ? seal(cfg.api_key, selfhost.secret, aiAad(cfg.kind, cfg.base_url)) : null;
    await setState('ai', { kind: cfg.kind, base_url: cfg.base_url || null, model: cfg.model, key_enc } satisfies StoredAi);
  },
};
