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
 *
 * Picking: the first model in the chain with a live slot, round-robin across that model's keys. On 429/5xx the slot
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
export interface GeminiResult { text: string; model: string; tokensIn: number; tokensOut: number; keyIndex: number }

/** Every slot of the chain is exhausted, cooling down or retired: the routes answer 503 ai_unavailable. */
export class AiUnavailable extends Error {}

const list = (name: string) => (process.env[name] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const first = (...lists: string[][]) => lists.find((l) => l.length > 0) ?? [];

export const geminiKeys = (chain: Chain = 'default') => {
  const base = first(list('GEMINI_API_KEYS'), list('GEMINI_API_KEY'));
  return [...new Set(chain === 'answer' ? first(list('GEMINI_API_KEYS_ANSWER'), list('GEMINI_API_KEY_ANSWER'), base) : base)];
};
export const geminiModels = (chain: Chain = 'default') =>
  chain === 'answer'
    ? first(list('GEMINI_MODELS_ANSWER'), DEFAULT_ANSWER_MODELS)
    : first(list('GEMINI_MODELS'), DEFAULT_MODELS);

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
}

export const slotId = (key: string, model: string) => createHash('sha256').update(`${key}\0${model}`).digest('hex').slice(0, 24);
export const redisKey = (id: string) => `ratelimit:gemini-slot:${id}`;
const stateOf = (id: string) => {
  let s = state.get(id);
  if (!s) state.set(id, (s = { cooldownUntil: 0, exhaustedUntil: 0, strikes: 0 }));
  return s;
};

/** The chain's slots in preference order: the answer chain is followed by the default one. */
function slotsFor(chain: Chain): Slot[] {
  const build = (c: Chain) => {
    const keys = geminiKeys(c);
    return geminiModels(c).flatMap((model) => keys.map((key, i) => ({ key, keyIndex: i, model, id: slotId(key, model) })));
  };
  const all = chain === 'answer' ? [...build('answer'), ...build('default')] : build('default');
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
async function liveSlots(chain: Chain): Promise<Slot[]> {
  const slots = slotsFor(chain);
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

function requestBody(prompt: string, maxOutputTokens: number, model: string) {
  // Gemma has no JSON mode; parseJson() strips a code fence. Only the 2.x Flash models take thinkingBudget 0
  // (2.5 Pro cannot turn thinking off); Gemini 3 and Gemma 4 are left at their default level (3.x Flash-Lite: minimal).
  // Gemini 3 keeps its default temperature 1.0: Google warns that a lower one can make it loop, which runs a JSON reply
  // into maxOutputTokens (thought tokens count against it too) and cuts it off.
  const gemma = /^gemma/.test(model);
  const budget = /^gemini-2\.[05]-flash/.test(model);
  const gemini3 = /^gemini-(?:[3-9]|\d{2,})\./.test(model);
  return {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      ...(gemma ? {} : { responseMimeType: 'application/json' }), maxOutputTokens, ...(gemini3 ? {} : { temperature: 0.3 }),
      ...(budget ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    },
  };
}

/** One completion on the chain, failing over across slots, at most min(live slots, MAX_TRIES) attempts. */
export async function generateOnPool(
  prompt: string, maxOutputTokens: number, chain: Chain, fetchImpl: typeof fetch, log?: FastifyBaseLogger
): Promise<GeminiResult> {
  if (!geminiKeys(chain).length) throw new Error('GEMINI_API_KEY is not set');
  const live = await liveSlots(chain);
  const tries = Math.min(live.length, MAX_TRIES);
  const tried = new Set<string>();
  for (let attempt = 0; attempt < tries; attempt++) {
    const slot = pick(live, tried);
    if (!slot) break;
    tried.add(slot.id);
    const st = stateOf(slot.id);
    const res = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(slot.model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': slot.key },
        body: JSON.stringify(requestBody(prompt, maxOutputTokens, slot.model)),
        signal: AbortSignal.timeout(Number(process.env.GEMINI_TIMEOUT_MS) || 75_000), // free-tier Flash-Lite took 25-35 s per call at peak; Cloudflare cuts a request at 100 s
      }
    );
    if (res.ok) {
      st.strikes = 0;
      const body: any = await res.json();
      // A thinking model may return its thoughts as parts of their own; only the answer is parsed.
      const text = (body?.candidates?.[0]?.content?.parts ?? []).filter((p: any) => !p?.thought).map((p: any) => p?.text ?? '').join('');
      const finish = body?.candidates?.[0]?.finishReason;
      log?.[finish && finish !== 'STOP' ? 'warn' : 'info']({ model: slot.model, keyIndex: slot.keyIndex, attempt, finish, maxOutputTokens }, 'Gemini request served');
      return {
        text, model: slot.model, keyIndex: slot.keyIndex,
        tokensIn: body?.usageMetadata?.promptTokenCount ?? 0,
        tokensOut: body?.usageMetadata?.candidatesTokenCount ?? 0,
      };
    }
    // The provider's body is read for its quota fields only; it never reaches logs or the client.
    const text = await res.text().catch(() => '');
    if (res.status === 429 || res.status >= 500) {
      if (res.status === 429) st.strikes++;
      if (res.status === 429 && text.includes('PerDay')) await exhaust(slot, secondsToPacificMidnight(), 'daily quota', log);
      else if (st.strikes >= MAX_429_STRIKES) await exhaust(slot, 3600, `${st.strikes} consecutive 429s`, log);
      else {
        const wait = retryAfterSeconds(res, text);
        st.cooldownUntil = Date.now() + wait * 1000;
        log?.warn({ model: slot.model, key: maskKey(slot.key), status: res.status, wait }, 'Gemini slot cooling down');
      }
      continue;
    }
    if (res.status === 401 || res.status === 403 || (res.status === 400 && text.includes('API_KEY_INVALID'))) {
      if (!retiredKeys.has(slot.key)) log?.error({ key: maskKey(slot.key), status: res.status }, 'Gemini key rejected, retiring its slots');
      retiredKeys.add(slot.key);
      continue;
    }
    if (res.status === 404) {
      if (!retiredModels.has(slot.model)) log?.error({ model: slot.model }, 'Gemini model not found, retiring its slots');
      retiredModels.add(slot.model);
      continue;
    }
    throw new Error(`gemini responded ${res.status}`);
  }
  throw new AiUnavailable(tried.size ? 'every Gemini slot tried failed' : 'no Gemini slot available');
}
