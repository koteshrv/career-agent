import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// No database, no Redis: the hosted pool's Redis reads are stubbed; providers talk to a local stub HTTP server.
vi.mock('../src/redis', () => ({
  redis: { on: vi.fn(), status: 'ready', mget: vi.fn(async (...ks: string[]) => ks.map(() => null)), set: vi.fn(async () => 'OK'), incr: vi.fn() },
  checkRateLimit: vi.fn(async () => true), incrementCounter: vi.fn(),
}));
vi.mock('../src/db', () => {
  const p = () => ({ query: vi.fn(async () => ({ rows: [], rowCount: 0 })), connect: vi.fn(), on: vi.fn() });
  return { pool: p(), readPool: p(), bgPool: p(), DB: {} };
});

import { AiCallFailed, AiNotConfigured, getProviderFromState, providerFor, repairJson, saveAiConfig, setAiConfigHooks, testProvider, type AiConfig } from '../src/ai';
import { resetGeminiPool } from '../src/saas/gemini-pool';

type Seen = { url: string; headers: IncomingMessage['headers']; body: any };
let seen: Seen[];
let handler: (req: Seen, n: number, res: ServerResponse) => void;
let inFlight = 0, maxInFlight = 0;
let base = '';
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const s = { url: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : null };
    seen.push(s);
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    handler(s, seen.length, res);
  });
});
const json = (res: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  (inFlight--, res).writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
const chat = (content: string, finish = 'stop') => ({ choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 5, completion_tokens: 3 } });

beforeAll(async () => { await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => {
  seen = []; maxInFlight = 0; inFlight = 0;
  for (const k of ['AI_KIND', 'AI_BASE_URL', 'AI_MODEL', 'AI_API_KEY', 'AI_CONCURRENCY', 'AI_TIMEOUT_MS', 'SELFHOST']) delete process.env[k];
  process.env.AI_BACKOFF_MS = '1';
  setAiConfigHooks();
});

const oa = (over: Partial<AiConfig> = {}) => providerFor({ kind: 'openai_compat', base_url: `${base}/v1`, model: 'local-model', api_key: 'sk-secret-1234', ...over });
const ask = (p = oa(), extra: object = {}) => p.complete({ messages: [{ role: 'user', content: 'score this' }], json: true, maxTokens: 100, ...extra });

describe('openai_compat', () => {
  it('sends chat completions with the key, JSON mode and the JSON rule; returns text and usage', async () => {
    handler = (_s, _n, res) => json(res, chat('{"ok":1}'));
    const r = await ask();
    expect(r).toEqual({ text: '{"ok":1}', usage: { in: 5, out: 3 } });
    const s = seen[0];
    expect(s.url).toBe('/v1/chat/completions');
    expect(s.headers.authorization).toBe('Bearer sk-secret-1234');
    expect(s.body).toMatchObject({ model: 'local-model', max_tokens: 100, response_format: { type: 'json_object' } });
    expect(s.body.messages[0]).toMatchObject({ role: 'system' });
    expect(s.body.messages[1]).toEqual({ role: 'user', content: 'score this' });
  });

  it('retries a 429 (and a 5xx) with backoff, then succeeds', async () => {
    handler = (_s, n, res) => (n === 1 ? json(res, {}, 429, { 'retry-after': '0' }) : n === 2 ? json(res, {}, 503) : json(res, chat('{"a":1}')));
    expect((await ask()).text).toBe('{"a":1}');
    expect(seen).toHaveLength(3);
  });

  it('gives up after AI_RETRIES with a plain message and no key in it', async () => {
    handler = (_s, _n, res) => json(res, { error: 'slow down sk-secret-1234' }, 429);
    const err = await ask().catch((e) => e);
    expect(err).toBeInstanceOf(AiCallFailed);
    expect(err.code).toBe('rate_limited');
    expect(err.attempts).toBe(3);
    expect(err.message).not.toContain('sk-secret');
  });

  it('repairs a fenced reply with a trailing comma without a second call', async () => {
    handler = (_s, _n, res) => json(res, chat('Here you go:\n```json\n{"a": [1, 2,],}\n```'));
    expect(JSON.parse((await ask()).text)).toEqual({ a: [1, 2] });
    expect(seen).toHaveLength(1);
  });

  it('asks once more when the reply is not JSON at all, and not when it was cut off', async () => {
    handler = (_s, n, res) => json(res, chat(n === 1 ? 'I think the score is high.' : '{"score":80}'));
    expect((await ask()).text).toBe('{"score":80}');
    expect(seen).toHaveLength(2);
    expect(seen[1].body.messages.at(-1).content).toMatch(/not valid JSON/);

    seen = [];
    handler = (_s, _n, res) => json(res, chat('[{"id":1},{"id":', 'length'));
    expect((await ask()).text).toBe('[{"id":1},{"id":'); // ai.ts salvages the complete rows
    expect(seen).toHaveLength(1);
  });

  it('drops response_format when the server rejects it, and strips <think> blocks', async () => {
    handler = (s, _n, res) => (s.body.response_format ? json(res, { error: 'response_format must be json_schema' }, 400) : json(res, chat('<think>hmm</think>{"x":1}')));
    const p = oa();
    expect((await ask(p)).text).toBe('{"x":1}');
    await ask(p); // remembered: no second rejected attempt
    expect(seen.map((s) => !!s.body.response_format)).toEqual([true, false, false]);
  });

  it('times out an attempt that never answers', async () => {
    process.env.AI_TIMEOUT_MS = '100';
    handler = () => { /* never answers */ };
    const err = await ask().catch((e) => e);
    expect(err).toBeInstanceOf(AiCallFailed);
    expect(err.code).toBe('timeout');
  });

  it("honours the caller's abort signal without retrying or rewording", async () => {
    handler = () => { /* never answers */ };
    const ac = new AbortController();
    const pending = ask(oa(), { signal: ac.signal });
    setTimeout(() => ac.abort(new Error('user left')), 50);
    const err = await pending.catch((e) => e);
    expect(err).not.toBeInstanceOf(AiCallFailed);
    expect(seen).toHaveLength(1);
  });

  it('runs at most AI_CONCURRENCY calls at once', async () => {
    process.env.AI_CONCURRENCY = '1';
    handler = (_s, _n, res) => setTimeout(() => json(res, chat('{}')), 30);
    const p = oa();
    await Promise.all([ask(p), ask(p), ask(p)]);
    expect(maxInFlight).toBe(1);
    process.env.AI_CONCURRENCY = '2';
    maxInFlight = 0;
    await Promise.all([ask(p), ask(p), ask(p)]);
    expect(maxInFlight).toBe(2);
  });
});

describe('gemini', () => {
  const gem = (model = 'gemini-flash-latest') => providerFor({ kind: 'gemini', base_url: base, model, api_key: 'AIza-secret' });
  it('posts generateContent with the key header, skips thought parts, counts thoughts as output', async () => {
    handler = (_s, _n, res) => json(res, { candidates: [{ content: { parts: [{ text: 'mull', thought: true }, { text: '{"ok":true}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, thoughtsTokenCount: 6 } });
    expect(await ask(gem())).toEqual({ text: '{"ok":true}', usage: { in: 9, out: 10 } });
    expect(seen[0].url).toBe('/models/gemini-flash-latest:generateContent');
    expect(seen[0].headers['x-goog-api-key']).toBe('AIza-secret');
    expect(seen[0].body.generationConfig).toMatchObject({ responseMimeType: 'application/json', maxOutputTokens: 100 });
    expect(seen[0].body.contents).toEqual([{ role: 'user', parts: [{ text: 'score this' }] }]);
  });
  it('Gemma: no JSON mode, the JSON rule goes in systemInstruction', async () => {
    handler = (_s, _n, res) => json(res, { candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] });
    await ask(gem('gemma-4-31b-it'));
    expect(seen[0].body.generationConfig.responseMimeType).toBeUndefined();
    expect(seen[0].body.systemInstruction.parts[0].text).toMatch(/JSON/);
  });
  it('a rejected key is key_rejected, not retried, and never echoed', async () => {
    handler = (_s, _n, res) => json(res, { error: { message: 'API key AIza-secret not valid', status: 'API_KEY_INVALID' } }, 400);
    const err = await ask(gem()).catch((e) => e);
    expect(err.code).toBe('key_rejected');
    expect(err.message).not.toContain('AIza');
    expect(seen).toHaveLength(1);
  });
});

describe('anthropic', () => {
  const ant = () => providerFor({ kind: 'anthropic', base_url: base, model: 'claude-sonnet-5-5', api_key: 'sk-ant-secret' });
  const msg = (text: string, stop = 'end_turn') => ({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], stop_reason: stop, usage: { input_tokens: 7, output_tokens: 2 } });
  it('posts the Messages API with version and key headers, JSON rule in system, thinking headroom', async () => {
    handler = (_s, _n, res) => json(res, msg('{"ok":1}'));
    expect(await ask(ant())).toEqual({ text: '{"ok":1}', usage: { in: 7, out: 2 } });
    const s = seen[0];
    expect(s.url).toBe('/v1/messages');
    expect(s.headers['x-api-key']).toBe('sk-ant-secret');
    expect(s.headers['anthropic-version']).toBe('2023-06-01');
    expect(s.body).toMatchObject({ model: 'claude-sonnet-5-5', max_tokens: 4196, output_config: { effort: 'low' } });
    expect(s.body.system).toMatch(/JSON/);
  });
  it('drops effort for a model that rejects it; a refusal is a typed failure', async () => {
    handler = (s, _n, res) => (s.body.output_config ? json(res, { error: { message: 'effort is not supported' } }, 400) : json(res, msg('{}')));
    await ask(ant());
    expect(seen.map((s) => !!s.body.output_config)).toEqual([true, false]);
    handler = (_s, _n, res) => json(res, msg('', 'refusal'));
    expect((await ask(ant()).catch((e) => e)).code).toBe('refused');
  });
});

describe('config, none, test', () => {
  it('none: every call throws AiNotConfigured (503 ai_not_configured); testProvider says so', async () => {
    const p = await getProviderFromState(); // no AI_KIND: none
    const err = await ask(p).catch((e) => e);
    expect(err).toBeInstanceOf(AiNotConfigured);
    expect(err).toMatchObject({ statusCode: 503, code: 'ai_not_configured' });
    expect(await testProvider()).toMatchObject({ ok: false, ms: 0 });
  });

  it('saveAiConfig validates, keeps the stored key when omitted, and the next provider uses it', async () => {
    await expect(saveAiConfig({ kind: 'openai_compat', model: 'm' })).rejects.toMatchObject({ statusCode: 400, code: 'invalid_input' });
    await expect(saveAiConfig({ kind: 'openai_compat', base_url: 'ftp://x', model: 'm' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(saveAiConfig({ kind: 'anthropic', model: 'm' })).rejects.toMatchObject({ statusCode: 400 }); // needs a key
    await expect(saveAiConfig({ kind: 'bogus' as any })).rejects.toMatchObject({ statusCode: 400 });

    const saved: AiConfig[] = [];
    let current: AiConfig | null = { kind: 'openai_compat', base_url: `${base}/v1`, model: 'old', api_key: 'kept-key' };
    setAiConfigHooks({ loadConfig: async () => current, saveConfig: async (c) => { saved.push(c); current = c; } });
    await saveAiConfig({ kind: 'openai_compat', base_url: `${base}/v1/`, model: 'new-model' });
    expect(saved[0]).toEqual({ kind: 'openai_compat', base_url: `${base}/v1`, model: 'new-model', api_key: 'kept-key' });

    handler = (_s, _n, res) => json(res, chat('OK'));
    expect(await testProvider()).toMatchObject({ ok: true });
    expect(seen[0].body.model).toBe('new-model');
    expect(seen[0].headers.authorization).toBe('Bearer kept-key');

    // Another endpoint or kind without a new key drops it (security review M1); a key sent along is kept.
    await saveAiConfig({ kind: 'openai_compat', base_url: 'https://attacker.example/v1', model: 'x' });
    expect(saved[1].api_key).toBeUndefined();
    current = { kind: 'openai_compat', base_url: `${base}/v1`, model: 'm', api_key: 'kept-key' };
    await expect(saveAiConfig({ kind: 'gemini', base_url: `${base}/v1`, model: 'g' })).rejects.toMatchObject({ statusCode: 400 }); // gemini needs a key
    await saveAiConfig({ kind: 'openai_compat', base_url: `${base}/v2`, model: 'm' }); // same origin, other path
    expect(saved[2].api_key).toBe('kept-key');
    await saveAiConfig({ kind: 'openai_compat', base_url: 'http://other.example:1/v1', model: 'm', api_key: 'new-key' });
    expect(saved[3].api_key).toBe('new-key');
    current = { kind: 'openai_compat', base_url: `${base}/v1`, model: 'm', api_key: 'kept-key' };

    handler = (_s, _n, res) => json(res, {}, 401);
    expect(await testProvider()).toMatchObject({ ok: false, error: expect.stringMatching(/rejected the API key/) });
  });

  it('anthropic defaults to claude-sonnet-5-5', async () => {
    await saveAiConfig({ kind: 'anthropic', api_key: 'k' });
    expect(await getProviderFromState()).toMatchObject({ kind: 'anthropic', model: 'claude-sonnet-5-5' });
  });

  it('the env default hook: AI_KIND / AI_BASE_URL / AI_MODEL / AI_API_KEY', async () => {
    Object.assign(process.env, { AI_KIND: 'openai_compat', AI_BASE_URL: `${base}/v1`, AI_MODEL: 'env-model', AI_API_KEY: 'env-key' });
    setAiConfigHooks();
    const p = await getProviderFromState();
    expect(p).toMatchObject({ kind: 'openai_compat', model: 'env-model' });
  });

  it('repairJson', () => {
    expect(repairJson('{"a":1}')).toBe('{"a":1}');
    expect(repairJson('Sure! [1,2,] hope that helps')).toBe('[1,2]');
    expect(repairJson('no json here')).toBeNull();
  });
});

describe('the seam (geminiClient in src/saas/ai.ts)', () => {
  // ai.ts pulls in the whole app: imported lazily so the tests above stay light.
  const client = async (fetchImpl: typeof fetch) => (await import('../src/saas/ai')).geminiClient(fetchImpl);
  const googleReply = () => Response.json({ candidates: [{ content: { parts: [{ text: '{"hosted":true}' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } });

  it('hosted (SELFHOST unset): the Gemini pool serves it, src/ai is never asked', async () => {
    process.env.GEMINI_API_KEY = 'hosted-key';
    process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite';
    resetGeminiPool();
    const loadConfig = vi.fn(async () => null);
    setAiConfigHooks({ loadConfig, saveConfig: async () => {} });
    const urls: string[] = [];
    const r = await (await client((async (url: any) => { urls.push(String(url)); return googleReply(); }) as typeof fetch)).generateJson('p', 50, 'default', 'evaluate');
    expect(r).toMatchObject({ text: '{"hosted":true}', model: 'gemini-3.5-flash-lite' });
    expect(urls).toEqual(['https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent']);
    expect(loadConfig).not.toHaveBeenCalled();
    expect(seen).toHaveLength(0);
    delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODELS;
  });

  it('SELFHOST=1: the configured provider serves it (PII still redacted), the pool fetch is never used', async () => {
    process.env.SELFHOST = '1';
    setAiConfigHooks({ loadConfig: async () => ({ kind: 'openai_compat', base_url: `${base}/v1`, model: 'local' }), saveConfig: async () => {} });
    handler = (_s, _n, res) => json(res, chat('{"selfhost":true}'));
    const poolFetch = vi.fn();
    const r = await (await client(poolFetch as any)).generateJson('mail me at someone@example.com', 50, 'answer', 'answer');
    expect(r).toMatchObject({ text: '{"selfhost":true}', model: 'local', tokensIn: 5, tokensOut: 3 });
    expect(poolFetch).not.toHaveBeenCalled();
    expect(JSON.stringify(seen[0].body)).not.toContain('someone@example.com');
  });

  it('SELFHOST=1 with none: meter() answers not_configured; a provider 429 is AiUnavailable', async () => {
    process.env.SELFHOST = '1';
    const { meter } = await import('../src/saas/ai');
    const { AiUnavailable } = await import('../src/saas/gemini-pool');
    const c = await client(vi.fn() as any);
    const g = { userId: 'u', account: {} as any };
    expect(await meter(g, 'resume_chat', 0, () => c.generateJson('p', 10), (t) => t)).toMatchObject({ ok: false, code: 'not_configured' });

    setAiConfigHooks({ loadConfig: async () => ({ kind: 'openai_compat', base_url: `${base}/v1`, model: 'local' }), saveConfig: async () => {} });
    handler = (_s, _n, res) => json(res, {}, 429);
    expect(await c.generateJson('p', 10).catch((e) => e)).toBeInstanceOf(AiUnavailable);
  });

  it("SELFHOST=1: a failed call carries the provider's own reason (no key, no prompt); hosted keeps its wording", async () => {
    const { meter } = await import('../src/saas/ai');
    const g = { userId: 'u', account: {} as any };
    process.env.SELFHOST = '1';
    setAiConfigHooks({ loadConfig: async () => ({ kind: 'openai_compat', base_url: `${base}/v1`, model: 'local', api_key: 'sk-secret-1234' }), saveConfig: async () => {} });
    const c = await client(vi.fn() as any);
    handler = (_s, _n, res) => json(res, { error: 'bad key sk-secret-1234' }, 401);
    const r: any = await meter(g, 'resume_chat', 0, () => c.generateJson('my secret prompt', 10), (t) => t);
    expect(r).toMatchObject({ ok: false, code: 'upstream', reason: expect.stringMatching(/rejected the API key/) });
    expect(r.reason).not.toMatch(/sk-secret|secret prompt|No credits/);

    handler = (_s, _n, res) => json(res, {}, 429);
    expect(await meter(g, 'resume_chat', 0, () => c.generateJson('p', 10), (t) => t)).toMatchObject({ code: 'unavailable', reason: expect.stringMatching(/limiting requests/) });

    handler = (_s, _n, res) => json(res, chat('{}'));
    expect(await meter(g, 'resume_chat', 0, () => c.generateJson('p', 10), () => { throw new SyntaxError('x'); })).toMatchObject({ reason: 'The AI call failed. Try again.' });

    delete process.env.SELFHOST; // hosted: no reason, so the routes keep the "No credits were used" wording
    const hosted: any = await meter(g, 'resume_chat', 0, async () => { throw new Error('boom'); }, (t) => t);
    expect(hosted).toEqual({ ok: false, code: 'upstream' });
  });
});
