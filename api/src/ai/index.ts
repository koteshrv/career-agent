import { trimTrailingSlashes } from '../strings';
import { modelCaps, requestBody, type CallInfo, type ModelFeature } from '../saas/gemini-pool';

/**
 * The self-host AI layer (contract section 7). With SELFHOST=1 every model call of src/saas/ai.ts goes through
 * runModel() here (the seam is geminiClient in ai.ts); without it this file is never called and the hosted Gemini pool
 * (src/saas/gemini-pool.ts) serves as before. Docs: docs/AI_PROVIDERS.md.
 *
 * Providers: gemini (generateContent with the user's key), openai_compat (chat completions: Ollama, LM Studio,
 * OpenRouter, Groq, OpenAI, the CLI bridge), anthropic (Messages API), none (every call throws AiNotConfigured, 503
 * ai_not_configured). Retry with backoff on 429/5xx/network, a per-attempt timeout, the caller's abort signal and a
 * per-process concurrency limit live here, not per feature. Nothing here logs: prompts, keys, outputs and provider error
 * bodies never leave this file, and error messages are plain language without the key.
 *
 * Env: AI_TIMEOUT_MS (per attempt, default 120000: local models are slow), AI_RETRIES (default 2), AI_CONCURRENCY
 * (default 2). The default config hook reads AI_KIND, AI_BASE_URL, AI_MODEL, AI_API_KEY.
 */

export type AiKind = 'gemini' | 'openai_compat' | 'anthropic' | 'none';
export const AI_KINDS: readonly AiKind[] = ['gemini', 'openai_compat', 'anthropic', 'none'];
/** What selfhost_state holds for the AI (api_key already decrypted by the hook). */
export interface AiConfig { kind: AiKind; base_url?: string; model: string; api_key?: string }
/** PUT /v1/selfhost/ai's body: an omitted api_key keeps the stored one, '' clears it. */
export type AiConfigInput = { kind: AiKind; base_url?: string | null; model?: string; api_key?: string | null };

export interface AiMessage { role: 'user' | 'assistant'; content: string }
export interface AiRequest { system?: string; messages: AiMessage[]; json?: boolean; maxTokens?: number; signal?: AbortSignal }
export interface AiResult { text: string; usage?: { in: number; out: number } }
export interface AiProvider { complete(req: AiRequest): Promise<AiResult> }
/** A provider built from a config: kind and model too, for the request log. */
export type ConfiguredProvider = AiProvider & { kind: AiKind; model: string };

/** How the stored config is read and written. api-core injects selfhost_state + AES-GCM; the default is env + memory. */
export interface AiConfigHooks { loadConfig(): Promise<AiConfig | null>; saveConfig(cfg: AiConfig): Promise<void> }

/** statusCode + a snake_case code: the error handler of src/saas/index.ts answers it as is (no import of the app here). */
export class AiHttpError extends Error {
  constructor(public statusCode: number, public code: string, message: string) { super(message); }
}
export class AiNotConfigured extends AiHttpError {
  constructor() { super(503, 'ai_not_configured', 'Add an AI key in Settings to use this.'); }
}
export type AiFailCode = 'key_rejected' | 'model_not_found' | 'rate_limited' | 'upstream' | 'network' | 'timeout' | 'bad_request' | 'refused' | 'empty';
/** A provider call that failed after its retries. `message` is safe to show; `code` goes to ai_requests.error_code. */
export class AiCallFailed extends Error {
  constructor(public code: AiFailCode, message: string, public attempts = 1) { super(message); }
}

export const DEFAULT_MODEL: Record<AiKind, string> = {
  gemini: 'gemini-flash-latest', openai_compat: '', anthropic: 'claude-sonnet-5-5', none: '',
};

// ---------------------------------------------------------------- config

const envNum = (name: string, d: number) => { const n = Number(process.env[name]); return Number.isFinite(n) && n >= 0 && process.env[name] !== '' ? n : d; };

let memory: AiConfig | null = null; // what the default hook "saved"
const envHooks: AiConfigHooks = {
  loadConfig: async () => {
    if (memory) return memory;
    const kind = (process.env.AI_KIND || 'none') as AiKind;
    if (!AI_KINDS.includes(kind)) return null;
    return { kind, base_url: process.env.AI_BASE_URL || undefined, model: process.env.AI_MODEL || DEFAULT_MODEL[kind], api_key: process.env.AI_API_KEY || undefined };
  },
  saveConfig: async (cfg) => { memory = cfg; },
};
let hooks: AiConfigHooks = envHooks;
let cached: { provider: ConfiguredProvider; at: number } | null = null;
const CACHE_MS = 30_000; // a config written behind saveAiConfig's back still lands within this

/** api-core calls this once at boot with its selfhost_state reader/writer. No argument restores the env default. */
export function setAiConfigHooks(h?: AiConfigHooks) { hooks = h ?? envHooks; memory = null; cached = null; }

/** The provider of the stored config (kind 'none' when nothing is stored). Cached for 30 s; saveAiConfig resets it. */
export async function getProviderFromState(): Promise<ConfiguredProvider> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.provider;
  const cfg = (await hooks.loadConfig()) ?? { kind: 'none', model: '' };
  cached = { provider: providerFor(cfg), at: Date.now() };
  return cached.provider;
}

const bad = (msg: string) => new AiHttpError(400, 'invalid_input', msg);

/** Where a key is sent: the origin of base_url ('' = the kind's own default endpoint). Keys are bound to kind + this. */
export const endpointOrigin = (base_url?: string | null) => {
  try { return base_url ? new URL(base_url).origin : ''; } catch { return ''; }
};

/**
 * Validates and stores the AI config (400 invalid_input on a bad one). An omitted api_key keeps the stored key only
 * while kind and the base_url origin stay the same: pointing a stored key at another endpoint needs the key again
 * (security review M1), else the key is dropped.
 */
export async function saveAiConfig(input: AiConfigInput): Promise<void> {
  const kind = input?.kind;
  if (!AI_KINDS.includes(kind)) throw bad('Pick an AI provider: gemini, openai_compat, anthropic or none.');
  const model = String(input.model ?? '').trim() || DEFAULT_MODEL[kind];
  if (kind !== 'none' && (!model || model.length > 200)) throw bad('Enter the model name.');
  let base_url = trimTrailingSlashes(String(input.base_url ?? '').trim()) || undefined;
  if (kind === 'openai_compat' && !base_url) throw bad('Enter the base URL of the OpenAI-compatible server, ending in /v1.');
  if (base_url) {
    let u: URL;
    try { u = new URL(base_url); } catch { throw bad('The base URL is not a valid URL.'); }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw bad('The base URL must start with http:// or https:// and carry no user name or password.');
    base_url = u.toString().replace(/\/+$/, '');
  }
  const old = await hooks.loadConfig().catch(() => null);
  const sameEndpoint = !!old && old.kind === kind && endpointOrigin(old.base_url) === endpointOrigin(base_url);
  const api_key = input.api_key === undefined || input.api_key === null
    ? (sameEndpoint ? old!.api_key : undefined)
    : String(input.api_key).trim() || undefined;
  if (api_key && api_key.length > 500) throw bad('That API key is too long.');
  if ((kind === 'gemini' || kind === 'anthropic') && !api_key) throw bad('Enter the API key.');
  await hooks.saveConfig(kind === 'none' ? { kind, model: '' } : { kind, base_url, model, api_key });
  cached = null;
}

/** POST /v1/selfhost/ai/test: one short completion on the stored config. Never throws. */
export async function testProvider(): Promise<{ ok: boolean; ms: number; error?: string }> {
  const t0 = Date.now();
  try {
    const p = await getProviderFromState();
    if (p.kind === 'none') return { ok: false, ms: 0, error: 'No AI provider is set up yet. Pick one and add its key.' };
    // 256 tokens: thinking models spend some before the answer.
    const r = await p.complete({ messages: [{ role: 'user', content: 'Reply with the single word OK.' }], maxTokens: 256 });
    return r.text.trim() ? { ok: true, ms: Date.now() - t0 } : { ok: false, ms: Date.now() - t0, error: 'The AI answered with no text.' };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, error: err instanceof AiCallFailed ? err.message : 'The test call failed.' };
  }
}

// ---------------------------------------------------------------- the seam

/** One JSON completion for a feature of src/saas/ai.ts, in its ModelResult shape. Throws AiNotConfigured or AiCallFailed. */
export async function runModel(_feature: ModelFeature | undefined, prompt: string, maxTokens: number, signal?: AbortSignal) {
  const p = await getProviderFromState();
  const r = await p.complete({ messages: [{ role: 'user', content: prompt }], json: true, maxTokens, signal });
  const info: CallInfo = { attempts: 1, trail: `${p.model}:ok`, inputChars: prompt.length, outputChars: r.text.length, thoughtTokens: 0 };
  return { ...info, text: r.text, model: p.model.slice(0, 200), tokensIn: r.usage?.in ?? 0, tokensOut: r.usage?.out ?? 0 };
}

// ---------------------------------------------------------------- limiter, retries

// ponytail: one process-wide FIFO semaphore; per-provider limits if several providers are ever configured at once.
let active = 0;
const waiting: (() => void)[] = [];
async function limited<T>(run: () => Promise<T>): Promise<T> {
  if (active >= Math.max(1, envNum('AI_CONCURRENCY', 2))) await new Promise<void>((r) => waiting.push(r));
  else active++;
  try { return await run(); } finally {
    const next = waiting.shift();
    if (next) next(); else active--;
  }
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(signal!.reason); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

/** One HTTP attempt's outcome: a parsed 2xx body, or the status and body text (never logged or shown). */
type Sent = { ok: true; body: any } | { ok: false; status: number; text: string; retryAfter: number };

/** POSTs JSON with the per-attempt timeout and the caller's signal; retries 429/5xx/network with backoff. */
async function post(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal | undefined, fetchImpl: typeof fetch): Promise<Sent & { attempts: number }> {
  const retries = envNum('AI_RETRIES', 2);
  const host = (() => { try { return new URL(url).host; } catch { return 'the AI provider'; } })();
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(envNum('AI_TIMEOUT_MS', 120_000));
    let sent: Sent;
    try {
      const res = await fetchImpl(url, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.ok) sent = { ok: true, body: await res.json() };
      else sent = { ok: false, status: res.status, text: await res.text().catch(() => ''), retryAfter: Number(res.headers.get('retry-after')) || 0 };
    } catch (err: any) {
      if (signal?.aborted) throw err; // the caller gave up: not ours to retry or reword
      if (timeout.aborted) throw new AiCallFailed('timeout', 'The AI provider took too long to answer. Try again, or pick a faster model.', attempt + 1);
      if (err instanceof SyntaxError) throw new AiCallFailed('upstream', 'The AI provider sent a reply that could not be read.', attempt + 1);
      if (attempt >= retries) throw new AiCallFailed('network', `Could not reach ${host}. Check that it is running and the base URL is right.`, attempt + 1);
      await sleep(backoff(attempt, 0), signal);
      continue;
    }
    if (sent.ok || (sent.status !== 429 && sent.status < 500) || attempt >= retries) return { ...sent, attempts: attempt + 1 };
    await sleep(backoff(attempt, sent.retryAfter), signal);
  }
}
/** 1 s, 2 s, ... with jitter, or the provider's Retry-After, capped at 20 s. */
const backoff = (attempt: number, retryAfterS: number) =>
  Math.min(20_000, retryAfterS > 0 ? retryAfterS * 1000 : envNum('AI_BACKOFF_MS', 1000) * 2 ** attempt * (0.75 + Math.random() / 2));

/** The plain-language error for a non-2xx reply; the body is only matched, never echoed. */
function httpError(s: { status: number; text: string }, model: string, attempts: number): AiCallFailed {
  if (s.status === 401 || s.status === 403 || /API_KEY_INVALID|invalid.{0,20}api.?key/i.test(s.text))
    return new AiCallFailed('key_rejected', 'The AI provider rejected the API key. Check the key in Settings.', attempts);
  if (s.status === 404) return new AiCallFailed('model_not_found', `The AI provider does not know the model "${model}". Check the model name in Settings.`, attempts);
  if (s.status === 429) return new AiCallFailed('rate_limited', 'The AI provider is limiting requests right now. Try again in a minute.', attempts);
  if (s.status >= 500) return new AiCallFailed('upstream', 'The AI provider had a server error. Try again in a minute.', attempts);
  return new AiCallFailed('bad_request', `The AI provider refused the request (HTTP ${s.status}). Check the model name in Settings.`, attempts);
}

// ---------------------------------------------------------------- JSON fallback

/**
 * The reply as parseable JSON text, or null: as is, else inside a ``` fence, else the outermost {...} or [...], each
 * also with trailing commas dropped. ai.ts parses the result again (and salvages a cut-off list on its own).
 */
export function repairJson(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i)?.[1];
  const t = (fenced ?? text).trim();
  const tries = [text.trim(), t];
  for (const [open, close] of [['{', '}'], ['[', ']']]) {
    const from = t.indexOf(open), to = t.lastIndexOf(close);
    if (from >= 0 && to > from) tries.push(t.slice(from, to + 1));
  }
  for (const c of tries.flatMap((s) => [s, s.replace(/,\s*([}\]])/g, '$1')])) {
    try { JSON.parse(c); return c; } catch { /* next */ }
  }
  return null;
}

type Raw = { text: string; truncated: boolean; usage?: { in: number; out: number } };
const JSON_RULE = 'Reply with one valid JSON value only: no prose, no code fences.';

/**
 * Shared by every provider: the concurrency slot, then the call; with `json`, a reply that is not JSON even after
 * repair is asked for once more.
 */
function provider(kind: AiKind, model: string, call: (req: AiRequest) => Promise<Raw>): ConfiguredProvider {
  return {
    kind, model,
    complete: (req) => limited(async () => {
      let r = await call(req);
      // A reply cut off at the token limit goes back as is: ai.ts keeps its complete rows, and repair would keep only one.
      if (!req.json || r.truncated) return { text: r.text, usage: r.usage };
      let fixed = repairJson(r.text);
      if (fixed === null) {
        r = await call({ ...req, messages: [...req.messages, { role: 'assistant', content: r.text }, { role: 'user', content: `That was not valid JSON. ${JSON_RULE}` }] });
        fixed = repairJson(r.text);
      }
      return { text: fixed ?? r.text, usage: r.usage };
    }),
  };
}

// ---------------------------------------------------------------- providers

const defaultFetch: typeof fetch = (...a) => globalThis.fetch(...a);

/** The provider for a config. `fetchImpl` is for tests. */
export function providerFor(cfg: AiConfig, fetchImpl: typeof fetch = defaultFetch): ConfiguredProvider {
  const base = cfg.base_url?.replace(/\/+$/, '');
  const key = cfg.api_key ?? '';
  const model = cfg.model || DEFAULT_MODEL[cfg.kind];
  const empty = (attempts: number) => new AiCallFailed('empty', 'The AI answered with no text. Try again, or pick another model.', attempts);

  if (cfg.kind === 'gemini') {
    // requestBody is the hosted pool's: the same JSON mode, thinking and temperature rules per model family.
    return provider('gemini', model, async (req) => {
      const caps = modelCaps(model);
      const body: any = requestBody('', req.maxTokens ?? 2048, model);
      body.contents = req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
      const system = [req.system, req.json && !caps.jsonMode ? JSON_RULE : ''].filter(Boolean).join('\n');
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      if (!req.json) delete body.generationConfig.responseMimeType;
      const s = await post(`${base || 'https://generativelanguage.googleapis.com/v1beta'}/models/${encodeURIComponent(model)}:generateContent`,
        { 'x-goog-api-key': key }, body, req.signal, fetchImpl);
      if (!s.ok) throw httpError(s, model, s.attempts);
      const cand = s.body?.candidates?.[0];
      const text = (cand?.content?.parts ?? []).filter((p: any) => !p?.thought).map((p: any) => p?.text ?? '').join('');
      if (!text.trim()) throw empty(s.attempts);
      const u = s.body?.usageMetadata;
      return { text, truncated: cand?.finishReason === 'MAX_TOKENS', usage: { in: u?.promptTokenCount ?? 0, out: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0) } };
    });
  }

  if (cfg.kind === 'openai_compat') {
    // Servers differ: LM Studio rejects response_format json_object, newer OpenAI models want max_completion_tokens.
    // A 400 naming either switches it for this provider and retries; the provider object lives until the config changes.
    let jsonFormat = true, completionTokens = false;
    return provider('openai_compat', model, async (req) => {
      for (let fix = 0; ; fix++) {
        const useFormat = req.json && jsonFormat;
        const body = {
          model,
          messages: [...(req.system || req.json ? [{ role: 'system', content: [req.system, req.json ? JSON_RULE : ''].filter(Boolean).join('\n') }] : []), ...req.messages],
          [completionTokens ? 'max_completion_tokens' : 'max_tokens']: req.maxTokens ?? 2048,
          ...(useFormat ? { response_format: { type: 'json_object' } } : {}),
        };
        const s = await post(`${base}/chat/completions`, key ? { authorization: `Bearer ${key}` } : {}, body, req.signal, fetchImpl);
        if (!s.ok) {
          if (s.status === 400 && fix < 2 && !completionTokens && /max_completion_tokens/.test(s.text)) { completionTokens = true; continue; }
          if (s.status === 400 && fix < 2 && useFormat) { jsonFormat = false; continue; }
          throw httpError(s, model, s.attempts);
        }
        const choice = s.body?.choices?.[0];
        const content = choice?.message?.content;
        const raw = Array.isArray(content) ? content.map((p: any) => p?.text ?? '').join('') : String(content ?? '');
        const text = raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim(); // reasoning models on Ollama inline their thoughts
        if (!text) throw empty(s.attempts);
        const u = s.body?.usage;
        return { text, truncated: choice?.finish_reason === 'length', usage: { in: u?.prompt_tokens ?? 0, out: u?.completion_tokens ?? 0 } };
      }
    });
  }

  if (cfg.kind === 'anthropic') {
    // No prefill on current models, so JSON is asked for in the system prompt. Thinking counts against max_tokens, so
    // the feature's cap gets headroom, and effort 'low' keeps it short; models without effort answer 400 and lose it.
    let effort = true;
    return provider('anthropic', model, async (req) => {
      for (let fix = 0; ; fix++) {
        const system = [req.system, req.json ? JSON_RULE : ''].filter(Boolean).join('\n');
        const body = {
          model, max_tokens: Math.min((req.maxTokens ?? 2048) + 4096, 32_000), messages: req.messages,
          ...(system ? { system } : {}), ...(effort ? { output_config: { effort: 'low' } } : {}),
        };
        const s = await post(`${base || 'https://api.anthropic.com'}/v1/messages`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body, req.signal, fetchImpl);
        if (!s.ok) {
          if (s.status === 400 && effort && fix < 1 && /effort|output_config/.test(s.text)) { effort = false; continue; }
          throw httpError(s, model, s.attempts);
        }
        if (s.body?.stop_reason === 'refusal') throw new AiCallFailed('refused', 'The AI declined this request.', s.attempts);
        const text = (s.body?.content ?? []).filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');
        if (!text.trim()) throw empty(s.attempts);
        const u = s.body?.usage;
        return { text, truncated: s.body?.stop_reason === 'max_tokens', usage: { in: u?.input_tokens ?? 0, out: u?.output_tokens ?? 0 } };
      }
    });
  }

  return { kind: 'none', model: '', complete: async () => { throw new AiNotConfigured(); } };
}
