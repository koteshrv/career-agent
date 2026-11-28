import { endpointOrigin, type AiConfig } from '../ai';

/**
 * Finds the CLI bridge (career-agent bridge/bridge.mjs) on the user's computer for Settings > AI > My CLI subscription.
 * The target is FIXED (BRIDGE_ORIGIN, what the compose file maps host.docker.internal to): nothing in a request picks
 * where this connects, so the route cannot be used to probe other hosts (no SSRF). /health needs no key; the model list
 * is read only with a key the user just pasted, or the saved AI key when it is already bound to this same endpoint
 * (security review M1). Short timeouts, no redirects, answers bounded; nothing is logged.
 */
export const BRIDGE_ORIGIN = 'http://host.docker.internal:8765';
export const BRIDGE_BASE_URL = `${BRIDGE_ORIGIN}/v1`;

export interface BridgeProbe { found: boolean; version: string | null; base_url: string; models: string[] | null; key_ok: boolean | null }

/** The saved AI key, only when the saved provider is the bridge itself. */
export const savedBridgeKey = (cfg: AiConfig | null) =>
  cfg?.kind === 'openai_compat' && endpointOrigin(cfg.base_url) === BRIDGE_ORIGIN ? cfg.api_key : undefined;

export async function probeBridge(apiKey?: string, fetchImpl: typeof fetch = (...a) => globalThis.fetch(...a)): Promise<BridgeProbe> {
  const out: BridgeProbe = { found: false, version: null, base_url: BRIDGE_BASE_URL, models: null, key_ok: null };
  try {
    const r = await fetchImpl(`${BRIDGE_ORIGIN}/health`, { redirect: 'error', signal: AbortSignal.timeout(1500) });
    const j: any = r.ok ? await r.json() : null;
    out.found = j?.ok === true;
    out.version = out.found && typeof j.version === 'string' ? j.version.slice(0, 32) : null;
  } catch { return out; }
  const key = apiKey?.trim();
  if (!out.found || !key || key.length > 500) return out;
  try {
    const r = await fetchImpl(`${BRIDGE_ORIGIN}/v1/models`, { headers: { authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (r.status === 401) out.key_ok = false;
    else if (r.ok) {
      const data: unknown = (await r.json() as any)?.data;
      out.key_ok = true;
      out.models = Array.isArray(data) ? data.map((m: any) => m?.id).filter((id): id is string => typeof id === 'string' && /^[\w.:-]{1,64}$/.test(id)).slice(0, 20) : [];
    }
  } catch { /* the bridge stopped between the two calls: found, key unknown */ }
  return out;
}
