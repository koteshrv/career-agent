import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { redis } from '../redis';

/**
 * Gemini calls over a pool of (key, model) slots, modelled on the seeder's SlotPool
 * (career-agent-seeder/extractor/ai_extractor.py). On the free tier every model has its own daily quota per project,
 * so a chain of models (and keys on other projects) multiplies what one key can serve.
 *
 * Env, read at call time:
 *   GEMINI_API_KEYS   comma list; unset: GEMINI_API_KEY. Keys in one Google Cloud project share its quota.
 *   GEMINI_MODELS     the default chain (evaluate, draft, tailor, resume import), in preference order;
 *                     unset: DEFAULT_MODELS. The single-model GEMINI_MODEL / GEMINI_MODEL_ANSWER are no longer read:
 *                     the production compose file pins GEMINI_MODEL to gemini-2.5-flash-lite (20 requests a day).
 *   GEMINI_API_KEYS_ANSWER / GEMINI_API_KEY_ANSWER   keys for the answer chain; unset: the default keys.
 *   GEMINI_MODELS_ANSWER   the answer chain (draft-answer, autofill-map); unset: DEFAULT_ANSWER_MODELS. The default
 *                     chain follows it as the fallback.
 *   GEMINI_MODELS_<FEATURE>   optional per-feature chain (EVALUATE, DRAFT, TAILOR, IMPORT, AUTOFILL, ANSWER, CHAT) to A/B one
 *                     feature; unset: the feature's chain above (EVALUATE/DRAFT/TAILOR/IMPORT: GEMINI_MODELS;
 *                     AUTOFILL/ANSWER: GEMINI_MODELS_ANSWER; CHAT: only the Gemma models of GEMINI_MODELS then GEMINI_MODELS_ANSWER). Slots of different chains share Redis exhaustion by key+model.
 *
 * Picking: the first model in the chain with a live slot, round-robin across that model's keys. On a 429 the slot
 * cools down for Retry-After (header or the body's RetryInfo, default 20 s); a per-day quota ("PerDay" in the body)
 * exhausts it until midnight Pacific, when Gemini's RPD resets; MAX_429_STRIKES 429s in a row exhaust it for an hour.
 * Exhaustion lives in Redis (a key per slot hash with a TTL), so restarts and other workers skip the slot too. A
 * rejected key (400 API_KEY_INVALID, 401, 403) retires all its slots, an unknown model (404) all of that model's, for
 * the life of the process. Keys never reach a log: they are shown as their last 4 characters, or their index.
 */
export const DEFAULT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
export const DEFAULT_ANSWER_MODELS = ['gemma-4-26b-a4b-it', 'gemma-4-31b-it'];
export const MAX_429_STRIKES = 3;
const MAX_TRIES = 6;
const DEFAULT_COOLDOWN_S = 20;

export type Chain = 'default' | 'answer';
/** A feature name for a per-feature override (GEMINI_MODELS_<FEATURE>); it still belongs to one of the two chains. */
export type ModelFeature = 'evaluate' | 'draft' | 'tailor' | 'import' | 'autofill' | 'answer' | 'chat';
/** attempts / trail (e.g. 'gemma-4-26b-a4b-it:timeout,gemini-3.5-flash-lite:ok') / sizes only: the log row never holds content. */
export interface CallInfo { attempts: number; trail: string; inputChars: number; outputChars: number; thoughtTokens: number }
export interface GeminiResult extends CallInfo { text: string; model: string; tokensIn: number; tokensOut: number; keyIndex: number }

/** Every slot of the chain is exhausted, cooling down or retired: the routes answer 503 ai_unavailable. */
export class AiUnavailable extends Error { info?: Partial<CallInfo> & { code: string } }
/** Slots answered but failed (timeout, 5xx, empty reply) or the request deadline ran out: the routes answer 502 upstream. */
export class UpstreamFailed extends Error { info?: Partial<CallInfo> & { code: string } }

/**
 * Time limits. Per attempt (a slow model must not eat the whole request): GEMINI_TIMEOUT_MS_<FEATURE>, else 25 s for
 * evaluate/draft/answer/autofill and 45 s for tailor/import, else the old global GEMINI_TIMEOUT_MS, else 75 s. Per request:
 * GEMINI_DEADLINE_MS (85 s, under Cloudflare's 100 s cut); each attempt gets min(its timeout, time left), and under
 * MIN_ATTEMPT_MS left no new attempt starts.
 */
const FEATURE_TIMEOUT_MS: Record<ModelFeature, number> = { evaluate: 25_000, draft: 25_000, answer: 25_000, autofill: 25_000, tailor: 45_000, import: 45_000, chat: 25_000 };
const MIN_ATTEMPT_MS = 5_000;
const envNum = (name: string, dflt: number) => Number(process.env[name]) || dflt;
export const attemptTimeoutMs = (feature?: ModelFeature) =>
  (feature && Number(process.env[`GEMINI_TIMEOUT_MS_${feature.toUpperCase()}`])) || (feature && FEATURE_TIMEOUT_MS[feature]) || envNum('GEMINI_TIMEOUT_MS', 75_000);
/** A chat turn gives up sooner than other calls (the user is watching and can send again): 50 s, else 85 s. */
const FEATURE_DEADLINE_MS: Partial<Record<ModelFeature, number>> = { chat: 50_000 };
export const deadlineMs = (feature?: ModelFeature) =>
  (feature && Number(process.env[`GEMINI_DEADLINE_MS_${feature.toUpperCase()}`])) || (feature && FEATURE_DEADLINE_MS[feature]) || envNum('GEMINI_DEADLINE_MS', 85_000);

/**
 * Per-model circuit breaker, in memory per process. GEMINI_BREAKER_FAILS (3) consecutive timeouts / 5xx / empty replies
 * within GEMINI_BREAKER_WINDOW_MS (60 s) open it for GEMINI_BREAKER_COOLDOWN_MS (120 s): the model is skipped, so users
 * do not pay a timeout each while it is flaky. After the cooldown one request probes it (half-open): success closes it,
 * failure re-opens it. If every model of a chain is open they are all tried anyway. 429s are quota, handled by cooldowns.
 */
type Breaker = { fails: number[]; openUntil: number; probeAt: number };
const breakers = new Map<string, Breaker>();
const breakerOf = (m: string) => { let b = breakers.get(m); if (!b) breakers.set(m, (b = { fails: [], openUntil: 0, probeAt: 0 })); return b; };
function breakerAllows(model: string): boolean {
  const b = breakerOf(model), now = Date.now();
  if (!b.openUntil) return true;
  if (now < b.openUntil) return false;
  if (now - b.probeAt < envNum('GEMINI_BREAKER_COOLDOWN_MS', 120_000)) return false; // a probe is in flight
  b.probeAt = now;
  return true;
}
function breakerFail(model: string, log?: FastifyBaseLogger) {
  const b = breakerOf(model), now = Date.now(), win = envNum('GEMINI_BREAKER_WINDOW_MS', 60_000);
  b.fails = [...b.fails.filter((t) => now - t < win), now];
  if (b.openUntil || b.fails.length >= envNum('GEMINI_BREAKER_FAILS', 3)) {
    if (!b.openUntil || now >= b.openUntil) log?.warn({ model, failures: b.fails.length }, 'Gemini circuit breaker opened');
    b.openUntil = now + envNum('GEMINI_BREAKER_COOLDOWN_MS', 120_000);
    b.fails = [];
    b.probeAt = 0;
  }
}
function breakerOk(model: string, log?: FastifyBaseLogger) {
  const b = breakers.get(model);
  if (!b) return;
  if (b.openUntil) log?.info({ model }, 'Gemini circuit breaker closed');
  b.fails = []; b.openUntil = 0; b.probeAt = 0;
}
/** Models whose breaker is open now, for the admin view. */
export const openBreakers = () => [...breakers].filter(([, b]) => b.openUntil > Date.now()).map(([model, b]) => ({ model, until: new Date(b.openUntil).toISOString() }));

const list = (name: string) => (process.env[name] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const first = (...lists: string[][]) => lists.find((l) => l.length > 0) ?? [];

export const geminiKeys = (chain: Chain = 'default') => {
  const base = first(list('GEMINI_API_KEYS'), list('GEMINI_API_KEY'));
  return [...new Set(chain === 'answer' ? first(list('GEMINI_API_KEYS_ANSWER'), list('GEMINI_API_KEY_ANSWER'), base) : base)];
};
export const geminiModels = (chain: Chain = 'default', feature?: ModelFeature) => {
  const own = feature ? list(`GEMINI_MODELS_${feature.toUpperCase()}`) : [];
  if (own.length) return own;
  const base = chain === 'answer' ? first(list('GEMINI_MODELS_ANSWER'), DEFAULT_ANSWER_MODELS) : first(list('GEMINI_MODELS'), DEFAULT_MODELS);
  // Resume chat is free to the user, so it runs on Gemma only (owner's choice, no paid model): the Gemma models of the
  // default chain, then those of the answer chain as the fallback (gemma-4-26b, then gemma-4-31b by default).
  if (feature !== 'chat') return base;
  const gemma = [...base, ...first(list('GEMINI_MODELS_ANSWER'), DEFAULT_ANSWER_MODELS)].filter((m) => /^gemma/.test(m));
  return [...new Set(gemma.length ? gemma : DEFAULT_ANSWER_MODELS)];
};

/**
 * What a model family accepts on generateContent (probed on the live API, Nov 2026). Gemma 4: systemInstruction works
 * (but the prompts here are one user turn, so none is sent), responseMimeType application/json answers 500, thinkingBudget
 * answers 400. Left at its default, Gemma thinks 200-1500 tokens that count against maxOutputTokens and cut real replies
 * off (finishReason MAX_TOKENS, empty text), so every Gemma request gets GEMMA_THINKING_HEADROOM (default 4096) extra
 * tokens. gemma-4-26b also takes thinkingConfig.thinkingLevel 'minimal' (0 thought tokens, 5x faster): sent by default,
 * GEMMA_THINKING_LEVEL=default drops it (low/medium/high are passed through). gemma-4-31b rejects it (minimal: 500, low:
 * 400; only high is accepted). Thoughts come back as parts marked thought:true. Unknown ids are
 * treated as Gemini 3 (JSON mode, no thinking config, default temperature), the safest shape.
 */
export interface ModelCaps { jsonMode: boolean; thinkingBudget0: boolean; temperature: boolean; thinkingLevel?: boolean }
export function modelCaps(model: string): ModelCaps {
  if (/^gemma/.test(model)) return { jsonMode: false, thinkingBudget0: false, temperature: true, thinkingLevel: /^gemma-4-26b/.test(model) };
  if (/^gemini-2\.[05]-flash/.test(model)) return { jsonMode: true, thinkingBudget0: true, temperature: true };
  if (/^gemini-2\./.test(model)) return { jsonMode: true, thinkingBudget0: false, temperature: true };
  return { jsonMode: true, thinkingBudget0: false, temperature: false };
}

export const maskKey = (key: string) => `…${key.slice(-4)}`;

type Slot = { key: string; keyIndex: number; model: string; id: string };
type State = { cooldownUntil: number; exhaustedUntil: number; strikes: number };

// Per process. ponytail: cooldowns are in memory, only exhaustion is shared through Redis; share cooldowns too if
// several replicas keep hitting the same per-minute limit.
const state = new Map<string, State>();
export const retiredKeys = new Set<string>();
const retiredModels = new Set<string>();
const roundRobin = new Map<string, number>();

/** Tests: forget every cooldown, strike and retirement. */
export function resetGeminiPool() {
  state.clear();
  retiredKeys.clear();
  retiredModels.clear();
  roundRobin.clear();
  breakers.clear();
}

export const slotId = (key: string, model: string) => createHash('sha256').update(`${key}\0${model}`).digest('hex').slice(0, 24);
export const redisKey = (id: string) => `ratelimit:gemini-slot:${id}`;
const stateOf = (id: string) => {
  let s = state.get(id);
  if (!s) state.set(id, (s = { cooldownUntil: 0, exhaustedUntil: 0, strikes: 0 }));
  return s;
};

/** The chain's slots in preference order: the answer chain is followed by the default one. */
function slotsFor(chain: Chain, feature?: ModelFeature): Slot[] {
  const build = (c: Chain, f?: ModelFeature) => {
    const keys = geminiKeys(c);
    return geminiModels(c, f).flatMap((model) => keys.map((key, i) => ({ key, keyIndex: i, model, id: slotId(key, model) })));
  };
  const all = chain === 'answer' ? [...build('answer', feature), ...build('default')] : build('default', feature);
  const seen = new Set<string>();
  return all.filter((s) => !seen.has(s.id) && seen.add(s.id) && !retiredKeys.has(s.key) && !retiredModels.has(s.model));
}

/** Seconds to the next midnight in America/Los_Angeles. ponytail: the hour around a DST change can be off by one. */
export function secondsToPacificMidnight(now = new Date()): number {
  const la = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
  const next = new Date(la);
  next.setHours(24, 0, 0, 0);
  return Math.max(60, Math.ceil((next.getTime() - la.getTime()) / 1000));
}

async function exhaust(slot: Slot, seconds: number, reason: string, log?: FastifyBaseLogger) {
  stateOf(slot.id).exhaustedUntil = Date.now() + seconds * 1000;
  log?.warn({ model: slot.model, key: maskKey(slot.key), seconds, reason }, 'Gemini slot exhausted');
  await redis.set(redisKey(slot.id), '1', 'EX', seconds).catch(() => {});
}

/** Live slots, in order: not retired, not cooling down, not exhausted here or in Redis (which fails open). */
async function liveSlots(chain: Chain, feature?: ModelFeature): Promise<Slot[]> {
  const slots = slotsFor(chain, feature);
  if (!slots.length) return [];
  const shared = await redis.mget(...slots.map((s) => redisKey(s.id))).catch(() => slots.map(() => null));
  const now = Date.now();
  return slots.filter((s, i) => {
    const st = stateOf(s.id);
    return !shared[i] && st.exhaustedUntil <= now && st.cooldownUntil <= now;
  });
}

/** The first model with a live slot, rotating across that model's keys. */
function pick(live: Slot[], tried: Set<string>): Slot | undefined {
  const open = live.filter((s) => !tried.has(s.id) && !retiredKeys.has(s.key) && !retiredModels.has(s.model));
  if (!open.length) return undefined;
  const model = open[0].model;
  const ofModel = open.filter((s) => s.model === model);
  const n = roundRobin.get(model) ?? 0;
  roundRobin.set(model, n + 1);
  return ofModel[n % ofModel.length];
}

export function retryAfterSeconds(res: Response, body: string): number {
  const header = Number(res.headers.get('retry-after'));
  if (Number.isFinite(header) && header > 0) return header;
  const m = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  return m ? Number(m[1]) : DEFAULT_COOLDOWN_S;
}

export function requestBody(prompt: string, maxOutputTokens: number, model: string) {
  // Capabilities per model family: see modelCaps. Gemini 3 keeps its default temperature 1.0: Google warns that a lower
  // one can make it loop, which runs a JSON reply into maxOutputTokens (thought tokens count against it too).
  const c = modelCaps(model);
  const level = c.thinkingLevel ? (process.env.GEMMA_THINKING_LEVEL || 'minimal') : '';
  const headroom = /^gemma/.test(model) && (!c.thinkingLevel || level === 'default') ? Number(process.env.GEMMA_THINKING_HEADROOM) || 4096 : 0;
  return {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      ...(c.jsonMode ? { responseMimeType: 'application/json' } : {}), maxOutputTokens: Math.min(maxOutputTokens + headroom, 32_768), ...(c.temperature ? { temperature: 0.3 } : {}),
      ...(c.thinkingBudget0 ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
      ...(level && level !== 'default' ? { thinkingConfig: { thinkingLevel: level } } : {}),
    },
  };
}

/** One completion on the chain, failing over across slots, at most min(live slots, MAX_TRIES) attempts, within the deadline. */
export async function generateOnPool(
  prompt: string, maxOutputTokens: number, chain: Chain, fetchImpl: typeof fetch, log?: FastifyBaseLogger, feature?: ModelFeature
): Promise<GeminiResult> {
  if (!geminiKeys(chain).length) throw new Error('GEMINI_API_KEY is not set');
  const started = Date.now();
  const deadline = started + deadlineMs(feature);
  try {
    return await poolRound(prompt, maxOutputTokens, chain, fetchImpl, log, feature, started, deadline);
  } catch (err: any) {
    // A provider blip (every slot answered 5xx or dropped) burns a round in seconds: pause once, then one more round.
    const pause = envNum('GEMINI_RETRY_PAUSE_MS', 2000);
    const blip = err instanceof UpstreamFailed && /^(5xx|network)$/.test(err.info?.code ?? '');
    if (!blip || deadline - Date.now() < pause + MIN_ATTEMPT_MS) throw err;
    log?.warn({ pauseMs: pause }, 'Every Gemini slot failed with a server error, retrying the chain once');
    await new Promise((r) => setTimeout(r, pause));
    return poolRound(prompt, maxOutputTokens, chain, fetchImpl, log, feature, started, deadline);
  }
}

async function poolRound(
  prompt: string, maxOutputTokens: number, chain: Chain, fetchImpl: typeof fetch, log: FastifyBaseLogger | undefined,
  feature: ModelFeature | undefined, started: number, deadline: number
): Promise<GeminiResult> {
  const perAttempt = attemptTimeoutMs(feature);
  const all = await liveSlots(chain, feature);
  const models = new Set(all.map((s) => s.model));
  const open = new Set([...models].filter((m) => !breakerAllows(m)));
  const live = open.size < models.size ? all.filter((s) => !open.has(s.model)) : all;
  const tries = Math.min(live.length, MAX_TRIES);
  const tried = new Set<string>();
  const trail: string[] = [];
  let lastCode = '';
  const fail = (m: string, code: string) => { trail.push(`${m}:${code}`); lastCode = code; };
  const info = (): CallInfo => ({ attempts: trail.filter((t) => t !== 'deadline').length, trail: trail.join(','), inputChars: prompt.length, outputChars: 0, thoughtTokens: 0 });
  for (let attempt = 0; attempt < tries; attempt++) {
    const left = deadline - Date.now();
    if (left < MIN_ATTEMPT_MS) { lastCode = 'deadline'; trail.push('deadline'); break; }
    const slot = pick(live, tried);
    if (!slot) break;
    tried.add(slot.id);
    const st = stateOf(slot.id);
    let res: Response;
    let body: any;
    try {
      res = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(slot.model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': slot.key },
          body: JSON.stringify(requestBody(prompt, maxOutputTokens, slot.model)),
          signal: AbortSignal.timeout(Math.min(perAttempt, left)),
        }
      );
      if (res.ok) body = await res.json(); // the timeout covers reading the body too
    } catch (err: any) {
      fail(slot.model, err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network');
      breakerFail(slot.model, log);
      log?.warn({ model: slot.model, key: maskKey(slot.key), code: lastCode, ms: Date.now() - started }, 'Gemini attempt failed, trying the next slot');
      continue;
    }
    if (res.ok) {
      // A thinking model may return its thoughts as parts of their own; only the answer is parsed.
      const text = (body?.candidates?.[0]?.content?.parts ?? []).filter((p: any) => !p?.thought).map((p: any) => p?.text ?? '').join('');
      const finish = body?.candidates?.[0]?.finishReason;
      if (!text.trim()) { // empty or cut off before any answer (MAX_TOKENS spent on thoughts): the next model may do better
        fail(slot.model, finish === 'MAX_TOKENS' ? 'empty_max_tokens' : 'empty');
        breakerFail(slot.model, log);
        log?.warn({ model: slot.model, finish }, 'Gemini returned no text, trying the next slot');
        continue;
      }
      st.strikes = 0;
      breakerOk(slot.model, log);
      trail.push(`${slot.model}:ok`);
      log?.[finish && finish !== 'STOP' ? 'warn' : 'info']({ model: slot.model, keyIndex: slot.keyIndex, attempt, attempts: trail.length, ms: Date.now() - started, finish, maxOutputTokens }, 'Gemini request served');
      return {
        text, model: slot.model, keyIndex: slot.keyIndex,
        tokensIn: body?.usageMetadata?.promptTokenCount ?? 0,
        tokensOut: body?.usageMetadata?.candidatesTokenCount ?? 0,
        ...info(), outputChars: text.length, thoughtTokens: body?.usageMetadata?.thoughtsTokenCount ?? 0,
      };
    }
    // The provider's body is read for its quota fields only; it never reaches logs or the client.
    const text = await res.text().catch(() => '');
    if (res.status === 429 || res.status >= 500) {
      if (res.status === 429) st.strikes++; else breakerFail(slot.model, log);
      fail(slot.model, res.status === 429 ? '429' : '5xx');
      if (res.status === 429 && text.includes('PerDay')) await exhaust(slot, secondsToPacificMidnight(), 'daily quota', log);
      else if (st.strikes >= MAX_429_STRIKES) await exhaust(slot, 3600, `${st.strikes} consecutive 429s`, log);
      else if (res.status === 429) { // a 5xx has no cooldown: the breaker handles a flaky model, and the retry round needs the slot
        const wait = retryAfterSeconds(res, text);
        st.cooldownUntil = Date.now() + wait * 1000;
        log?.warn({ model: slot.model, key: maskKey(slot.key), status: res.status, wait }, 'Gemini slot cooling down');
      }
      continue;
    }
    if (res.status === 401 || res.status === 403 || (res.status === 400 && text.includes('API_KEY_INVALID'))) {
      if (!retiredKeys.has(slot.key)) log?.error({ key: maskKey(slot.key), status: res.status }, 'Gemini key rejected, retiring its slots');
      retiredKeys.add(slot.key);
      fail(slot.model, 'key_rejected');
      continue;
    }
    if (res.status === 404) {
      if (!retiredModels.has(slot.model)) log?.error({ model: slot.model }, 'Gemini model not found, retiring its slots');
      retiredModels.add(slot.model);
      fail(slot.model, 'model_not_found');
      continue;
    }
    const e = new Error(`gemini responded ${res.status}`);
    (e as any).info = { ...info(), code: `http_${res.status}` };
    throw e;
  }
  // Slow or broken answers are an upstream failure (502); only quota, retirement or nothing to try is "unavailable" (503).
  const upstream = /^(timeout|network|5xx|empty|empty_max_tokens|deadline)$/.test(lastCode);
  const err = upstream ? new UpstreamFailed('every Gemini slot tried failed or ran out of time') : new AiUnavailable(tried.size ? 'every Gemini slot tried failed' : 'no Gemini slot available');
  err.info = { ...info(), code: lastCode || 'no_slot' };
  throw err;
}
