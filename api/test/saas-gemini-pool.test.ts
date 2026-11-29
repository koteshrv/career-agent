import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redis } from '../src/redis';
import { costUsd } from '../src/saas/caps';
import {
  AiUnavailable, DEFAULT_ANSWER_MODELS, DEFAULT_MODELS, generateOnPool, modelCaps, requestBody, resetGeminiPool, secondsToPacificMidnight,
} from '../src/saas/gemini-pool';

const ENV = ['GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GEMINI_API_KEY_ANSWER', 'GEMINI_API_KEYS_ANSWER', 'GEMINI_MODEL', 'GEMINI_MODELS',
  'GEMINI_MODEL_ANSWER', 'GEMINI_MODELS_ANSWER', 'GEMINI_MODELS_EVALUATE', 'GEMINI_MODELS_AUTOFILL'];

/** Each call records (key, model); `reply(key, model)` decides the response, default 200 with `{"ok":1}`. */
let calls: { key: string; model: string; body: any }[];
let reply: (key: string, model: string) => Response | undefined;
const ok = () => Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } });
const fakeFetch = (async (url: any, init: any) => {
  const model = decodeURIComponent(String(url).match(/models\/([^:]+):/)![1]);
  const key = init.headers['x-goog-api-key'];
  calls.push({ key, model, body: JSON.parse(init.body) });
  return reply(key, model) ?? ok();
}) as typeof fetch;
const quota429 = (perDay = false, retry = '7s') => new Response(JSON.stringify({
  error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [
    { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: perDay ? 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' : 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: retry },
  ] },
}), { status: 429 });
const run = (chain: 'default' | 'answer' = 'default', log?: any) => generateOnPool('prompt', 100, chain, fakeFetch, log);

beforeEach(async () => {
  for (const k of ENV) delete process.env[k];
  resetGeminiPool();
  calls = [];
  reply = () => undefined;
  const keys = await redis.keys('ratelimit:gemini-slot:*');
  if (keys.length) await redis.del(...keys);
});

describe('Gemini slot pool', () => {
  it('runs one more round after a pause when every slot answers 5xx, and not after that', async () => {
    process.env.GEMINI_API_KEY = 'k';
    process.env.GEMINI_RETRY_PAUSE_MS = '1';
    let n = 0;
    reply = () => (++n <= 2 ? new Response('overloaded', { status: 503 }) : undefined); // both models fail in round one
    expect((await run()).text).toBe('{"ok":1}');
    expect(calls.length).toBe(3);
    n = -100;
    calls = [];
    await expect(run()).rejects.toThrow('every Gemini slot');
    expect(calls.length).toBe(4); // two rounds of two, then it gives up
    delete process.env.GEMINI_RETRY_PAUSE_MS;
  });

  it('defaults to the 3.5 / 3.1 Flash-Lite chain and the Gemma 4 answer chain, on the single GEMINI_API_KEY', async () => {
    expect(DEFAULT_MODELS).toEqual(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
    expect(DEFAULT_ANSWER_MODELS).toEqual(['gemma-4-26b-a4b-it', 'gemma-4-31b-it']);
    process.env.GEMINI_API_KEY = 'single-key-0001';
    process.env.GEMINI_MODEL = 'gemini-2.5-flash-lite'; // the old single-model variable is no longer read
    const r = await run();
    expect(r).toMatchObject({ text: '{"ok":1}', model: 'gemini-3.5-flash-lite', keyIndex: 0, tokensIn: 10, tokensOut: 2 });
    expect(calls[0].key).toBe('single-key-0001');
    expect(calls[0].body.generationConfig.responseMimeType).toBe('application/json');
    expect(calls[0].body.generationConfig.thinkingConfig).toBeUndefined();
    expect((await run('answer')).model).toBe('gemma-4-26b-a4b-it');
    expect(calls[1].body.generationConfig.responseMimeType).toBeUndefined();
    delete process.env.GEMINI_API_KEY;
    await expect(run()).rejects.toThrow('GEMINI_API_KEY is not set');
  });

  it('keeps thinkingBudget 0 for the 2.5 Flash models only, and drops thought parts', async () => {
    process.env.GEMINI_API_KEY = 'k';
    process.env.GEMINI_MODELS = 'gemini-2.5-flash-lite';
    reply = () => Response.json({ candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: '{"a":1}' }] } }] });
    expect((await run()).text).toBe('{"a":1}');
    expect(calls[0].body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });

  it('round-robins across keys within the preferred model', async () => {
    process.env.GEMINI_API_KEYS = 'key-aaaa, key-bbbb ,key-cccc';
    process.env.GEMINI_API_KEY = 'ignored-when-keys-set';
    for (let i = 0; i < 6; i++) await run();
    expect(calls.map((c) => c.key)).toEqual(['key-aaaa', 'key-bbbb', 'key-cccc', 'key-aaaa', 'key-bbbb', 'key-cccc']);
    expect(new Set(calls.map((c) => c.model))).toEqual(new Set(['gemini-3.5-flash-lite']));
  });

  it('on a per-minute 429 cools the slot down for RetryInfo and serves from the next model', async () => {
    process.env.GEMINI_API_KEY = 'k1';
    reply = (_k, model) => (model === 'gemini-3.5-flash-lite' ? quota429(false, '30s') : undefined);
    expect((await run()).model).toBe('gemini-3.1-flash-lite');
    expect(calls.map((c) => c.model)).toEqual(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
    // Cooling down: the next request goes straight to the second model.
    calls = [];
    reply = () => undefined;
    expect((await run()).model).toBe('gemini-3.1-flash-lite');
    expect(calls).toHaveLength(1);
  });

  it('marks a per-day 429 exhausted until midnight Pacific in Redis, skipped after a restart', async () => {
    process.env.GEMINI_API_KEY = 'k1';
    reply = (_k, model) => (model === 'gemini-3.5-flash-lite' ? quota429(true) : undefined);
    expect((await run()).model).toBe('gemini-3.1-flash-lite');
    const [key] = await redis.keys('ratelimit:gemini-slot:*');
    expect(key).toBeDefined();
    const ttl = await redis.ttl(key);
    expect(Math.abs(ttl - secondsToPacificMidnight())).toBeLessThanOrEqual(2);
    resetGeminiPool(); // a restart: memory is gone, Redis is not
    calls = [];
    reply = () => undefined;
    expect((await run()).model).toBe('gemini-3.1-flash-lite');
    expect(calls).toHaveLength(1);
  });

  it('exhausts a slot for an hour after 3 consecutive 429s', async () => {
    process.env.GEMINI_API_KEY = 'k1';
    process.env.GEMINI_MODELS = 'm-one';
    reply = () => quota429(false, '0.001s');
    for (let i = 0; i < 3; i++) {
      await expect(run()).rejects.toBeInstanceOf(AiUnavailable);
      await new Promise((r) => setTimeout(r, 5));
    }
    const [key] = await redis.keys('ratelimit:gemini-slot:*');
    expect(await redis.ttl(key)).toBeGreaterThan(3500);
  });

  it('retires every slot of a rejected key, logging it masked, never in full', async () => {
    process.env.GEMINI_API_KEYS = 'bad-key-9999,good-key-1234';
    reply = (key) => (key.startsWith('bad') ? new Response('{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}', { status: 400 }) : undefined);
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    expect((await run('default', log)).keyIndex).toBe(1);
    for (let i = 0; i < 4; i++) await run('default', log);
    expect(calls.filter((c) => c.key.startsWith('bad'))).toHaveLength(1);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error.mock.calls[0][0]).toMatchObject({ key: '…9999' });
    expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls])).not.toMatch(/bad-key|good-key/);
  });

  it('retires a model that answers 404 on every key', async () => {
    process.env.GEMINI_API_KEYS = 'k1,k2';
    reply = (_k, model) => (model === 'gemini-3.5-flash-lite' ? new Response('', { status: 404 }) : undefined);
    expect((await run()).model).toBe('gemini-3.1-flash-lite');
    calls = [];
    await run();
    expect(calls.map((c) => c.model)).toEqual(['gemini-3.1-flash-lite']);
  });

  it('answers fall back from the Gemma chain to the default chain, on their own keys when set', async () => {
    process.env.GEMINI_API_KEY = 'main-key';
    process.env.GEMINI_API_KEY_ANSWER = 'answer-key';
    reply = (_k, model) => (model.startsWith('gemma') ? quota429(true) : undefined);
    const r = await run('answer');
    expect(calls.map((c) => `${c.key}/${c.model}`)).toEqual([
      'answer-key/gemma-4-26b-a4b-it', 'answer-key/gemma-4-31b-it', 'main-key/gemini-3.5-flash-lite',
    ]);
    expect(r.model).toBe('gemini-3.5-flash-lite');
  });

  it('throws AiUnavailable when every slot is exhausted, after at most 6 tries', async () => {
    process.env.GEMINI_API_KEYS = 'a,b,c,d';
    reply = () => quota429(true);
    await expect(run()).rejects.toBeInstanceOf(AiUnavailable);
    expect(calls).toHaveLength(6);
    calls = [];
    await expect(run()).rejects.toBeInstanceOf(AiUnavailable); // the 6 exhausted are skipped; 2 left
    expect(calls).toHaveLength(2);
    calls = [];
    await expect(run()).rejects.toThrow('no Gemini slot available');
    expect(calls).toHaveLength(0);
  });

  it('prices the new models from the pricing page, Gemma at zero, an unknown model at the dearest', () => {
    expect(costUsd('gemini-3.5-flash-lite', 1e6, 1e6)).toBeCloseTo(0.3 + 2.5);
    expect(costUsd('gemini-3.1-flash-lite', 1e6, 1e6)).toBeCloseTo(0.25 + 1.5);
    expect(costUsd('gemini-2.5-flash-lite', 1e6, 1e6)).toBeCloseTo(0.5);
    expect(costUsd('gemma-4-26b-a4b-it', 1e6, 1e6)).toBe(0);
    expect(costUsd('gemma-4-31b-it', 1e6, 1e6)).toBe(0);
    expect(costUsd('gemini-9-unknown', 1e6, 1e6)).toBeCloseTo(0.5 + 3);
  });

  it('computes the seconds to the next midnight in Los Angeles', () => {
    expect(secondsToPacificMidnight(new Date('2026-10-18T06:59:00Z'))).toBe(60); // 23:59 PDT
    expect(secondsToPacificMidnight(new Date('2026-12-18T07:00:00Z'))).toBe(3600); // 23:00 PST
    expect(secondsToPacificMidnight(new Date('2026-12-18T08:00:00Z'))).toBe(86_400); // midnight PST
  });

  it('builds each model family\'s request from its capabilities: Gemma gets no JSON mode and no thinking config', () => {
    const cfg = (m: string) => requestBody('p', 50, m).generationConfig as any;
    expect(modelCaps('gemma-4-26b-a4b-it')).toEqual({ jsonMode: false, thinkingBudget0: false, temperature: true, thinkingLevel: true });
    expect(cfg('gemma-4-26b-a4b-it')).toEqual({ maxOutputTokens: 50, temperature: 0.3, thinkingConfig: { thinkingLevel: 'minimal' } });
    expect(modelCaps('gemma-4-31b-it').thinkingLevel).toBe(false);
    expect(cfg('gemma-4-31b-it')).toEqual({ maxOutputTokens: 50 + 4096, temperature: 0.3 }); // rejects thinkingLevel; thoughts get headroom
    process.env.GEMMA_THINKING_LEVEL = 'default'; // default thinking: no config, headroom for the thoughts that count against the cap
    expect(cfg('gemma-4-26b-a4b-it')).toEqual({ maxOutputTokens: 50 + 4096, temperature: 0.3 });
    delete process.env.GEMMA_THINKING_LEVEL;
    expect(cfg('gemini-3.5-flash-lite')).toEqual({ responseMimeType: 'application/json', maxOutputTokens: 50 });
    expect(cfg('gemini-2.5-flash')).toEqual({ responseMimeType: 'application/json', maxOutputTokens: 50, temperature: 0.3, thinkingConfig: { thinkingBudget: 0 } });
    expect(cfg('gemini-2.5-pro').thinkingConfig).toBeUndefined();
    expect(cfg('some-future-model')).toEqual({ responseMimeType: 'application/json', maxOutputTokens: 50 }); // unknown: the safest shape
    expect(requestBody('p', 1, 'gemma-4-31b-it').contents).toEqual([{ role: 'user', parts: [{ text: 'p' }] }]); // no systemInstruction anywhere
  });

  it('GEMINI_MODELS_<FEATURE> overrides one feature and falls back to its chain; the answer chain keeps the default one behind it', async () => {
    process.env.GEMINI_API_KEY = 'k';
    process.env.GEMINI_MODELS_EVALUATE = 'gemma-4-31b-it';
    await generateOnPool('p', 10, 'default', fakeFetch, undefined, 'evaluate');
    await generateOnPool('p', 10, 'default', fakeFetch, undefined, 'tailor');
    expect(calls.map((c) => c.model)).toEqual(['gemma-4-31b-it', DEFAULT_MODELS[0]]);
    process.env.GEMINI_MODELS_AUTOFILL = 'gemini-3.1-flash-lite';
    await generateOnPool('p', 10, 'answer', fakeFetch, undefined, 'autofill');
    await generateOnPool('p', 10, 'answer', fakeFetch, undefined, 'answer');
    expect(calls.slice(2).map((c) => c.model)).toEqual(['gemini-3.1-flash-lite', DEFAULT_ANSWER_MODELS[0]]);
  });
});
