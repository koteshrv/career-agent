/**
 * Bring-your-own-key providers other than Gemini (Gemini's call lives in gemini.ts), plus model listing for all four.
 * Every call goes from this browser straight to the provider with the user's key; nothing reaches api.careeragent.fyi.
 * No host permissions: all four hosts answer the CORS preflight for chrome-extension:// origins (checked 2026-11-06),
 * so wxt.config.ts only lists them in connect-src.
 */
import { BridgeError } from './messages';
import type { Provider } from '../types';

interface ProviderInfo {
  label: string;
  host: string;
  keyUrl: string;
  placeholder: string;
  defaultModel: string;
}

export const PROVIDERS: Record<Provider, ProviderInfo> = {
  gemini: { label: 'Google Gemini', host: 'https://generativelanguage.googleapis.com', keyUrl: 'https://aistudio.google.com/app/apikey', placeholder: 'AIza…', defaultModel: 'gemini-2.5-flash-lite' },
  openai: { label: 'OpenAI', host: 'https://api.openai.com', keyUrl: 'https://platform.openai.com/api-keys', placeholder: 'sk-…', defaultModel: 'gpt-5-mini' },
  anthropic: { label: 'Anthropic Claude', host: 'https://api.anthropic.com', keyUrl: 'https://console.anthropic.com/settings/keys', placeholder: 'sk-ant-…', defaultModel: 'claude-haiku-5-5' },
  xai: { label: 'xAI Grok', host: 'https://api.x.ai', keyUrl: 'https://console.x.ai', placeholder: 'xai-…', defaultModel: 'grok-4-fast' },
};
export const isProvider = (v: unknown): v is Provider => typeof v === 'string' && v in PROVIDERS;

/** Masks the key and anything shaped like a provider key, for text that may reach the UI or console. */
export function redactKeys(text: string, key = ''): string {
  let out = String(text ?? '');
  if (key.length >= 8) out = out.split(key).join('[key]');
  return out.replace(/\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{20,}|xai-[0-9A-Za-z_-]{20,})/g, '[key]');
}

const TIMEOUT_MS = 45_000;

async function call(p: Provider, key: string, path: string, init: { body?: object; headers?: Record<string, string> } = {}): Promise<any> {
  const headers: Record<string, string> = { ...(p === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } : p === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` }), ...init.headers };
  if (init.body) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${PROVIDERS[p].host}${path}`, { method: init.body ? 'POST' : 'GET', headers, credentials: 'omit', body: init.body ? JSON.stringify(init.body) : undefined, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'TimeoutError';
    throw new BridgeError(timedOut ? 'TIMEOUT' : 'UNREACHABLE', timedOut ? `${PROVIDERS[p].label} did not answer within 45 seconds. Try again.` : `Can't reach ${new URL(PROVIDERS[p].host).hostname}. Check your connection and try again.`);
  }
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    const said = redactKeys(String(body?.error?.message ?? body?.error ?? '').slice(0, 300), key);
    const label = PROVIDERS[p].label;
    if (res.status === 429) throw new BridgeError('RATE_LIMITED', `${label} rate-limited your key (429).${said ? ` ${said}` : ''} Wait a minute and try again.`);
    if (res.status === 400 || res.status === 401 || res.status === 403) throw new BridgeError('UNAUTHENTICATED', `${label} rejected the request (${res.status}): ${said || 'check the API key in Settings.'}`);
    if (res.status === 404) throw new BridgeError('PROVIDER_ERROR', `${label} has no such model for this key (404). Pick another model in Settings.`);
    throw new BridgeError('PROVIDER_ERROR', `${label} answered ${res.status}.${said ? ` ${said}` : ''} Try again in a minute.`);
  }
  return body;
}

/** One JSON-answer completion on OpenAI, Anthropic or xAI. */
export async function completeOther(p: Exclude<Provider, 'gemini'>, key: string, model: string, prompt: string, maxTokens: number): Promise<string> {
  const k = key.trim();
  if (!k) throw new BridgeError('NOT_CONNECTED', `Add your ${PROVIDERS[p].label} API key in Settings.`);
  if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(model)) throw new BridgeError('BAD_PAYLOAD', `"${redactKeys(model, k)}" is not a model id.`);
  if (p === 'anthropic') {
    const r = await call(p, k, '/v1/messages', { body: { model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] } });
    return (r.content ?? []).map((b: any) => (b?.type === 'text' ? b.text : '')).join('');
  }
  // Reasoning models spend part of the budget thinking, so leave room (ponytail: flat x4, per-model tuning if answers get cut).
  const r = await call(p, k, '/v1/chat/completions', { body: { model, max_completion_tokens: Math.max(maxTokens * 4, 1024), response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] } });
  return String(r.choices?.[0]?.message?.content ?? '');
}

const NOT_CHAT = /embed|whisper|tts|dall-e|image|audio|moderation|realtime|transcribe|search|computer-use|davinci|babbage|imagine|video/i;

/** Model ids the key can use, newest first where the provider says so. */
export async function listModels(p: Provider, key: string): Promise<string[]> {
  const k = key.trim();
  if (!k) throw new BridgeError('NOT_CONNECTED', `Paste your ${PROVIDERS[p].label} API key first.`);
  if (p === 'gemini') {
    const r = await call(p, k, '/v1beta/models?pageSize=200');
    return (r.models ?? []).filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent') && !NOT_CHAT.test(m.name)).map((m: any) => String(m.name).replace(/^models\//, ''));
  }
  const r = await call(p, k, p === 'anthropic' ? '/v1/models?limit=100' : '/v1/models');
  const ids: string[] = (r.data ?? []).map((m: any) => String(m.id));
  return (p === 'anthropic' ? ids : ids.filter((id) => !NOT_CHAT.test(id) && (p === 'xai' ? /^grok/.test(id) : /^(gpt|o\d|chatgpt)/.test(id)))).sort();
}
