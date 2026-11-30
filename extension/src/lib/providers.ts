/**
 * Direct calls to the user's own AI provider (BYOK mode), from the background worker. Three wire formats, one
 * `complete()`:
 *   gemini         POST {base}/v1beta/models/{model}:generateContent        x-goog-api-key
 *   openai_compat  POST {base}/chat/completions                             Authorization: Bearer (omitted without a key)
 *   anthropic      POST {base}/v1/messages                                  x-api-key + anthropic-version
 * The key travels in a header only (never a URL), only to the provider's own base URL, and is stripped from every error
 * text shown. `fetch` is a parameter so tests stub it.
 */
import { BridgeError } from './messages';
import { providerBase, PROVIDERS, type ByokConfig } from './mode';

export interface CompleteRequest {
  system?: string;
  /** Alternating turns, the first from the user. */
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  maxTokens?: number;
  signal?: AbortSignal;
}

type Fetch = typeof fetch;
export const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 2048;

export interface BuiltRequest { url: string; init: RequestInit }

/** The HTTP request for `req` on this provider. Pure. */
export function buildRequest(cfg: ByokConfig, req: CompleteRequest): BuiltRequest {
  const base = providerBase(cfg);
  const max = req.maxTokens ?? DEFAULT_MAX_TOKENS;
  const post = (headers: Record<string, string>, body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    credentials: 'omit',
    ...(req.signal ? { signal: req.signal } : {}),
  });
  if (cfg.kind === 'gemini') {
    return {
      url: `${base}/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`,
      init: post({ 'x-goog-api-key': cfg.apiKey }, {
        ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
        contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: max },
      }),
    };
  }
  if (cfg.kind === 'anthropic') {
    return {
      url: `${base}/v1/messages`,
      init: post({ 'x-api-key': cfg.apiKey, 'anthropic-version': ANTHROPIC_VERSION, 'anthropic-dangerous-direct-browser-access': 'true' }, {
        model: cfg.model,
        max_tokens: max,
        ...(req.system ? { system: req.system } : {}),
        messages: req.messages,
      }),
    };
  }
  // openai_compat. OpenAI's own newer models take max_completion_tokens; every other compatible server takes max_tokens.
  const official = new URL(base).hostname === 'api.openai.com';
  return {
    url: `${base}/chat/completions`,
    init: post(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}, {
      model: cfg.model,
      messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), ...req.messages],
      [official ? 'max_completion_tokens' : 'max_tokens']: max,
    }),
  };
}

/** The text of the first answer in the provider's JSON, or ''. */
export function readText(kind: ByokConfig['kind'], body: unknown): string {
  const b = body as Record<string, any> | null;
  if (kind === 'gemini') return (b?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: unknown }) => (typeof p?.text === 'string' ? p.text : '')).join('');
  if (kind === 'anthropic') return (b?.content ?? []).map((p: { type?: string; text?: unknown }) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('');
  const c = b?.choices?.[0]?.message?.content;
  return typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: { text?: unknown }) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
}

/** Removes the key (and anything shaped like one) from text that may reach the UI or the console. */
export function redact(text: string, key: string): string {
  let out = key.length >= 6 ? text.split(key).join('[key]') : text;
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{16,})/g, '[key]');
  return out;
}

const label = (cfg: ByokConfig) => PROVIDERS[cfg.kind].label.replace(/ \(.*/, '');

/** A non-2xx answer as a BridgeError with text the panel shows as is. */
export async function failure(cfg: ByokConfig, res: Response): Promise<BridgeError> {
  const j = (await res.json().catch(() => null)) as { error?: { message?: unknown } | string; message?: unknown } | null;
  const raw = typeof j?.error === 'string' ? j.error : typeof j?.error?.message === 'string' ? j.error.message : typeof j?.message === 'string' ? j.message : '';
  const said = redact(raw, cfg.apiKey).slice(0, 200);
  const who = label(cfg);
  if (res.status === 401 || res.status === 403) return new BridgeError('UNAUTHENTICATED', `${who} rejected the key (${res.status}). Check it in Settings.${said ? ` ${said}` : ''}`);
  if (res.status === 404) return new BridgeError('PROVIDER_ERROR', `${who} could not find the model "${cfg.model}" or the address. Check both in Settings.`);
  if (res.status === 429) return new BridgeError('RATE_LIMITED', `${who} says you are over its rate or quota limit. Wait a minute, or check your plan.${said ? ` ${said}` : ''}`);
  return new BridgeError('PROVIDER_ERROR', `${who} could not answer (error ${res.status}).${said ? ` ${said}` : ' Try again in a minute.'}`);
}

/** One completion. Rejects with a BridgeError whose message is ready to show. */
export async function complete(cfg: ByokConfig, req: CompleteRequest, f: Fetch = fetch, timeoutMs = 60_000): Promise<string> {
  const signal = req.signal ?? AbortSignal.timeout(timeoutMs);
  const { url, init } = buildRequest(cfg, { ...req, signal });
  let res: Response;
  try {
    res = await f(url, init);
  } catch (e) {
    if (signal.aborted) throw new BridgeError('TIMEOUT', `${label(cfg)} took too long to answer. Try again.`);
    throw new BridgeError('UNREACHABLE', `Can't reach ${new URL(url).host}. ${isLocal(url) ? 'Is the server running, and does the address in Settings match?' : 'Check your connection.'}`);
  }
  if (!res.ok) throw await failure(cfg, res);
  const text = readText(cfg.kind, await res.json().catch(() => null)).trim();
  if (!text) throw new BridgeError('PROVIDER_ERROR', `${label(cfg)} sent an empty answer. Try again, or pick another model.`);
  return text;
}

const isLocal = (url: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(url).hostname);

/** The Settings "Test connection" button: a one-word completion. Never throws. */
export async function testProvider(cfg: ByokConfig, f: Fetch = fetch): Promise<{ ok: true; ms: number } | { ok: false; error: string }> {
  const t = Date.now();
  try {
    await complete(cfg, { messages: [{ role: 'user', content: 'Reply with the word OK.' }], maxTokens: 256 }, f, 20_000);
    return { ok: true, ms: Date.now() - t };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The model ids this key can use, from the provider's own list (Gemini: those that can generate text). [] when it cannot be read. */
export async function listModels(cfg: ByokConfig, f: Fetch = fetch): Promise<string[]> {
  const base = providerBase(cfg);
  const get = (url: string, headers: Record<string, string>) => f(url, { headers, credentials: 'omit', signal: AbortSignal.timeout(10_000) });
  try {
    if (cfg.kind === 'gemini') {
      const res = await get(`${base}/v1beta/models?pageSize=200`, { 'x-goog-api-key': cfg.apiKey });
      const j = (await res.json()) as { models?: Array<{ name?: string; supportedGenerationMethods?: string[] }> };
      return (j.models ?? []).filter((m) => m.supportedGenerationMethods?.includes('generateContent') && m.name).map((m) => m.name!.replace(/^models\//, ''));
    }
    const res = await (cfg.kind === 'anthropic'
      ? get(`${base}/v1/models?limit=100`, { 'x-api-key': cfg.apiKey, 'anthropic-version': ANTHROPIC_VERSION, 'anthropic-dangerous-direct-browser-access': 'true' })
      : get(`${base}/models`, cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}));
    if (!res.ok) return [];
    const j = (await res.json()) as { data?: Array<{ id?: string }> };
    return (j.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9._:/@+-]{1,128}$/.test(id));
  } catch {
    return [];
  }
}
