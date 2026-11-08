import { beforeEach, describe, expect, it, vi } from 'vitest';

// Fully mocked: no database, no Redis, no network.
vi.mock('../src/db', () => ({ pool: { query: vi.fn() }, bgPool: { query: vi.fn(), connect: vi.fn() } }));
vi.mock('../src/saas/caps', () => ({ aiPaused: vi.fn(), costUsd: vi.fn(), DAY_START: '', embedDailyMax: () => 0, embedBudgetExempt: () => false })); // imports the whole app
const store = new Map<string, string>();
vi.mock('../src/redis', () => ({
  redis: {
    mget: vi.fn(async (...ks: string[]) => ks.map((k) => store.get(k) ?? null)),
    set: vi.fn(async (k: string, v: string) => { store.set(k, v); return 'OK'; }),
  },
}));

import { EMBED_DIMS, EmbedKeysExhausted, embedTexts, resetEmbedKeys } from '../src/saas/embed';
import { resetGeminiPool } from '../src/saas/gemini-pool';

let calls: { key: string; n: number; first: string }[];
let reply: (key: string, call: number) => Response | undefined;
let clock: number;
let slept: number[];
const vec = () => new Array(EMBED_DIMS).fill(0.5);
const fetchImpl = (async (_url: any, init: any) => {
  const reqs = JSON.parse(init.body).requests;
  const key = init.headers['x-goog-api-key'];
  calls.push({ key, n: reqs.length, first: reqs[0].content.parts[0].text });
  return reply(key, calls.length) ?? Response.json({
    embeddings: reqs.map((r: any) => ({ values: vec().map((v) => v + parseInt(r.content.parts[0].text.split('#')[1] ?? '0', 10)) })),
  });
}) as typeof fetch;
const deps = { fetchImpl, now: () => clock, sleep: async (ms: number) => { slept.push(ms); clock += ms; } };
const run = (texts: string[]) => embedTexts(texts, undefined, deps);
const texts = (n: number, chars = 40) => Array.from({ length: n }, (_, i) => `t#${i}`.padEnd(chars, 'x'));
const quota429 = (perDay = false, retry = '7s') => new Response(JSON.stringify({
  error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [
    { violations: [{ quotaId: perDay ? 'EmbedRequestsPerDayPerProjectPerModel' : 'EmbedContentTokensPerMinute' }] },
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: retry },
  ] },
}), { status: 429 });

beforeEach(() => {
  for (const k of ['GEMINI_API_KEY', 'EMBED_TPM', 'EMBED_RPM', 'EMBED_RPD']) delete process.env[k];
  process.env.GEMINI_API_KEYS = 'key-aaaa,key-bbbb,key-cccc';
  store.clear();
  resetGeminiPool();
  resetEmbedKeys();
  calls = [];
  slept = [];
  clock = Date.now();
  reply = () => undefined;
});

describe('embedTexts over several keys', () => {
  it('rotates round-robin across the keys and keeps order', async () => {
    const out = [await run(texts(2)), await run(texts(2)), await run(texts(2)), await run(texts(2))];
    expect(calls.map((c) => c.key)).toEqual(['key-aaaa', 'key-bbbb', 'key-cccc', 'key-aaaa']);
    expect(out[0].vectors).toHaveLength(2);
    expect(out[0].tokens).toBe(Math.ceil(80 / 4));
  });

  it('splits a batch over the TPM ceiling into sub-batches, in order, spread over the keys', async () => {
    // 100 texts of 1500 chars = ~375 tokens each = 37,500 tokens, over the 28,000 default.
    const input = texts(100, 1500);
    const { vectors } = await run(input);
    expect(calls.map((c) => c.n)).toEqual([74, 26]); // floor(28000 / 375) = 74
    expect(calls[0].key).not.toBe(calls[1].key);
    expect(calls[1].first).toBe(input[74]);
    expect(vectors).toHaveLength(100);
    expect(vectors.map((v) => v[0] - 0.5)).toEqual(input.map((_, i) => i)); // order preserved
    expect(slept).toEqual([]);
  });

  it('honours EMBED_TPM and waits when every key is at its ceiling', async () => {
    process.env.EMBED_TPM = '100';
    process.env.GEMINI_API_KEYS = 'key-aaaa';
    await run(texts(10, 40)); // 100 tokens: the whole minute for the one key
    await run(texts(1, 40));
    expect(calls).toHaveLength(2);
    expect(slept.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(59_000);
  });

  it('moves to the next key on a 429 with Retry-After, and cools the first down', async () => {
    reply = (key) => (key === 'key-aaaa' ? new Response('{}', { status: 429, headers: { 'retry-after': '30' } }) : undefined);
    const { vectors } = await run(texts(3));
    expect(calls.map((c) => c.key)).toEqual(['key-aaaa', 'key-bbbb']);
    expect(vectors).toHaveLength(3);
    await run(texts(1)); // key-aaaa is cooling down for 30 s: skipped
    expect(calls.map((c) => c.key)).toEqual(['key-aaaa', 'key-bbbb', 'key-cccc']);
    expect(slept).toEqual([]);
  });

  it('waits out the cooldown when the only key is rate limited', async () => {
    process.env.GEMINI_API_KEYS = 'key-aaaa';
    reply = (_k, call) => (call === 1 ? quota429(false, '7s') : undefined);
    await run(texts(1));
    expect(calls).toHaveLength(2);
    expect(slept[0]).toBeGreaterThanOrEqual(6_900);
  });

  it('a PerDay 429 exhausts the key (and marks it in Redis); the batch goes to another key', async () => {
    reply = (key) => (key === 'key-aaaa' ? quota429(true) : undefined);
    await run(texts(1));
    expect(calls.map((c) => c.key)).toEqual(['key-aaaa', 'key-bbbb']);
    expect(store.size).toBe(1);
    await run(texts(1));
    await run(texts(1));
    expect(calls.slice(2).map((c) => c.key)).toEqual(['key-cccc', 'key-bbbb']);
    // a restart: in-memory state gone, Redis still skips the key
    resetEmbedKeys();
    calls = [];
    await run(texts(1));
    await run(texts(1));
    expect(calls.map((c) => c.key)).not.toContain('key-aaaa');
  });

  it('retires a rejected key without counting it as a failure', async () => {
    reply = (key) => (key === 'key-aaaa' ? new Response('{"error":{"message":"API_KEY_INVALID"}}', { status: 400 }) : undefined);
    await run(texts(1));
    await run(texts(1));
    await run(texts(1));
    expect(calls.map((c) => c.key)).toEqual(['key-aaaa', 'key-bbbb', 'key-cccc', 'key-bbbb']);
  });

  it('throws EmbedKeysExhausted when every key is out of quota for the day', async () => {
    reply = () => quota429(true);
    await expect(run(texts(1))).rejects.toBeInstanceOf(EmbedKeysExhausted);
    expect(calls).toHaveLength(3);
    await expect(run(texts(1))).rejects.toBeInstanceOf(EmbedKeysExhausted); // no more calls
    expect(calls).toHaveLength(3);
  });

  it('stops a key at EMBED_RPD', async () => {
    process.env.EMBED_RPD = '1';
    process.env.GEMINI_API_KEYS = 'key-aaaa,key-bbbb';
    await run(texts(1));
    await run(texts(1));
    await expect(run(texts(1))).rejects.toBeInstanceOf(EmbedKeysExhausted);
    expect(calls).toHaveLength(2);
  });

  it('gives up after bounded failures with the status only', async () => {
    reply = () => new Response('secret provider body', { status: 503, headers: { 'retry-after': '1' } });
    await expect(run(texts(1))).rejects.toThrow(/^gemini embed responded 503$/);
    expect(calls).toHaveLength(6);
  });

  it('rejects a response with the wrong number of vectors', async () => {
    reply = () => Response.json({ embeddings: [{ values: vec() }] });
    await expect(run(texts(2))).rejects.toThrow('unexpected shape');
  });
});

describe('PerDay exhaustion', () => {
  it('is not counted as a failure: more exhausted keys than MAX_FAILURES still ends in EmbedKeysExhausted', async () => {
    process.env.GEMINI_API_KEYS = Array.from({ length: 8 }, (_, i) => `key-${i}${i}${i}${i}`).join(',');
    reply = () => quota429(true);
    await expect(run(texts(2))).rejects.toBeInstanceOf(EmbedKeysExhausted);
    expect(calls).toHaveLength(8);
  });
});
