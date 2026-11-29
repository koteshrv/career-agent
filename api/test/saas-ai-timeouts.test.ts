import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { AiUnavailable, attemptTimeoutMs, generateOnPool, openBreakers, resetGeminiPool, UpstreamFailed } from '../src/saas/gemini-pool';
import { meter } from '../src/saas/ai';
import { accountFor, getUsage } from '../src/saas/credits';

const ENV = ['GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GEMINI_MODELS', 'GEMINI_TIMEOUT_MS', 'GEMINI_TIMEOUT_MS_EVALUATE', 'GEMINI_DEADLINE_MS',
  'GEMINI_BREAKER_FAILS', 'GEMINI_BREAKER_WINDOW_MS', 'GEMINI_BREAKER_COOLDOWN_MS'];
const ok = () => Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 7 } });

/** A fake fetch whose behaviour per model is 'ok' | 'slow' (honours the abort signal) | '500' | 'empty'. */
let behave: Record<string, string>;
let calls: { model: string }[];
const fake = (async (url: any, init: any) => {
  const model = decodeURIComponent(String(url).match(/models\/([^:]+):/)![1]);
  calls.push({ model });
  const b = behave[model] ?? 'ok';
  if (b === 'slow') return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)));
  if (b === 'late') { await new Promise((r) => setTimeout(r, 150)); return ok(); }
  if (b === '500') return new Response('boom', { status: 500 });
  if (b === 'empty') return Response.json({ candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS' }] });
  return ok();
}) as typeof fetch;

beforeEach(async () => {
  for (const k of ENV) delete process.env[k];
  process.env.GEMINI_API_KEY = 'k-test-0001';
  process.env.GEMINI_MODELS = 'm-a,m-b,m-c';
  resetGeminiPool();
  behave = {};
  calls = [];
  const keys = await redis.keys('ratelimit:gemini-slot:*');
  if (keys.length) await redis.del(...keys);
});
afterEach(() => vi.useRealTimers());

// Fake timers only for the pool tests that wait; AbortSignal.timeout is a native timer, so those use short real timeouts.
const go = (feature: any = 'evaluate') => generateOnPool('prompt', 100, 'default', fake, undefined, feature);

describe('AI call timeouts', () => {
  it('has per-feature defaults, env overrides and the old global as fallback', () => {
    expect(attemptTimeoutMs('evaluate')).toBe(25_000);
    expect(attemptTimeoutMs('tailor')).toBe(45_000);
    process.env.GEMINI_TIMEOUT_MS_EVALUATE = '9000';
    expect(attemptTimeoutMs('evaluate')).toBe(9000);
    expect(attemptTimeoutMs()).toBe(75_000);
    process.env.GEMINI_TIMEOUT_MS = '30000';
    expect(attemptTimeoutMs()).toBe(30_000);
  });

  it('a slow first model times out and the second answers; trail, thought tokens and sizes recorded', async () => {
    behave['m-a'] = 'slow';
    process.env.GEMINI_TIMEOUT_MS_EVALUATE = '300';
    const t0 = Date.now();
    const r = await go();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.model).toBe('m-b');
    expect(r).toMatchObject({ attempts: 2, trail: 'm-a:timeout,m-b:ok', thoughtTokens: 7, inputChars: 6, outputChars: 8 });
  });

  it('falls straight through 5xx and empty/MAX_TOKENS replies', async () => {
    behave['m-a'] = '500';
    behave['m-b'] = 'empty';
    const r = await go();
    expect(r.model).toBe('m-c');
    expect(r.trail).toBe('m-a:5xx,m-b:empty_max_tokens,m-c:ok');
  });

  it('all models slow: UpstreamFailed before the deadline, no attempt under the 5 s floor', async () => {
    behave = { 'm-a': 'slow', 'm-b': 'slow', 'm-c': 'slow' };
    process.env.GEMINI_TIMEOUT_MS_EVALUATE = '3000'; // per attempt
    process.env.GEMINI_DEADLINE_MS = '9000'; // total: 3 s + 3 s, then 3 s left (< the 5 s floor): no third attempt
    const t0 = Date.now();
    const err: any = await go().catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamFailed);
    expect(err.info).toMatchObject({ code: 'deadline', trail: 'm-a:timeout,m-b:timeout,deadline', attempts: 2 });
    expect(Date.now() - t0).toBeLessThan(9000);
    expect(calls.map((c) => c.model)).toEqual(['m-a', 'm-b']);
  }, 15_000);

  it('quota exhaustion is still AiUnavailable (503), not an upstream failure', async () => {
    const f = (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch;
    await expect(generateOnPool('p', 10, 'default', f)).rejects.toBeInstanceOf(AiUnavailable);
  });
});

// 'empty' replies: a 5xx also puts the slot on a 20 s cooldown of its own, which already hides it for a while.
describe('circuit breaker', () => {
  it('opens after 3 failures, skips the model, probes once after the cooldown and closes on success', async () => {
    process.env.GEMINI_BREAKER_COOLDOWN_MS = '400';
    behave['m-a'] = 'empty';
    for (let i = 0; i < 3; i++) await go();
    expect(openBreakers().map((b) => b.model)).toEqual(['m-a']);
    calls = [];
    expect((await go()).trail).toBe('m-b:ok'); // m-a skipped, no penalty
    expect(calls.map((c) => c.model)).toEqual(['m-b']);

    await new Promise((r) => setTimeout(r, 450));
    behave['m-a'] = 'late'; // the probe is still in flight when the second request arrives
    calls = [];
    const [r1, r2] = await Promise.all([go(), go()]); // exactly one probe
    expect(calls.filter((c) => c.model === 'm-a')).toHaveLength(1);
    expect([r1.model, r2.model].sort()).toEqual(['m-a', 'm-b']);
    expect(openBreakers()).toEqual([]);
  });

  it('a failed probe re-opens it; failures outside the window do not add up', async () => {
    process.env.GEMINI_BREAKER_COOLDOWN_MS = '300';
    behave['m-a'] = 'empty';
    for (let i = 0; i < 3; i++) await go();
    await new Promise((r) => setTimeout(r, 350));
    await go(); // the probe fails
    expect(openBreakers()).toHaveLength(1);
    calls = [];
    await go();
    expect(calls.map((c) => c.model)).toEqual(['m-b']);

    resetGeminiPool();
    process.env.GEMINI_BREAKER_WINDOW_MS = '200';
    for (let i = 0; i < 2; i++) await go();
    await new Promise((r) => setTimeout(r, 250));
    await go();
    expect(openBreakers()).toEqual([]);
  });

  it('when every model is open they are all tried anyway', async () => {
    behave = { 'm-a': 'empty', 'm-b': 'empty', 'm-c': 'empty' };
    for (let i = 0; i < 3; i++) await go().catch(() => {});
    expect(openBreakers()).toHaveLength(3);
    behave = {};
    expect((await go()).model).toBe('m-a');
  });
});

describe('request log and charge', () => {
  let userId: string;
  beforeEach(async () => {
    await pool.query('TRUNCATE users, ai_requests CASCADE');
    userId = (await pool.query(`INSERT INTO users (email) VALUES ('x@example.com') RETURNING id`)).rows[0].id;
    await pool.query(`INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end)
       VALUES ($1, 'razorpay', 's1', 'pro', 'active', 'month', 'INR', 299, NOW() + INTERVAL '20 days')`, [userId]);
  });
  const g = async () => ({ userId, account: await accountFor(userId) });
  const used = async () => (await getUsage(userId)).credits.used;

  it('a failed request charges nothing and logs the trail, error code, latency and sizes', async () => {
    behave = { 'm-a': '500', 'm-b': '500', 'm-c': '500' };
    const r = await meter(await g(), 'ai_evaluate', 1, () => go() as any, (t) => t);
    expect(r).toMatchObject({ ok: false, code: 'upstream' });
    expect(await used()).toBe(0);
    const row = (await pool.query('SELECT * FROM ai_requests')).rows[0];
    expect(row).toMatchObject({ status: 'upstream_error', credits: 0, credits_q: 0, attempts: 3, error_code: '5xx', models_tried: 'm-a:5xx,m-b:5xx,m-c:5xx', input_chars: 6 });
    expect(row.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it('a success after a fallback charges the true weight once and logs it in quarters', async () => {
    behave['m-a'] = '500';
    const r = await meter(await g(), 'ai_evaluate', 1, () => go() as any, (t) => t);
    expect(r.ok).toBe(true);
    expect(await used()).toBe(0.5); // evaluate weighs 0.5; ai_requests.credits is the unit count (1)
    const row = (await pool.query('SELECT * FROM ai_requests')).rows[0];
    expect(row).toMatchObject({ status: 'ok', model: 'm-b', credits: 1, credits_q: 2, attempts: 2, thought_tokens: 7, tokens_in: 10, tokens_out: 2, output_chars: 8 });
    expect(Number(row.cost_usd)).toBeGreaterThan(0);
  });
});

describe('GET /v1/admin/ai-usage', () => {
  const PROXY = 'proxy-secret-for-tests';
  const hdr = { 'x-admin-proxy-token': PROXY, 'x-admin-proxy-email': 'owner@example.com' };
  it('groups tokens, latency and fallback rate, and is admin only', async () => {
    process.env.ADMIN_EMAILS = 'owner@example.com';
    process.env.ADMIN_PROXY_TOKEN = PROXY;
    await app.ready();
    await pool.query('TRUNCATE users, ai_requests CASCADE');
    const u = (await pool.query(`INSERT INTO users (email) VALUES ('a@example.com') RETURNING id`)).rows[0].id;
    const ins = (status: string, lat: number, attempts: number, thought: number, q: number) => pool.query(
      `INSERT INTO ai_requests (id, user_id, feature, model, credits, tokens_in, tokens_out, thought_tokens, latency_ms, attempts, credits_q, status)
       VALUES (gen_random_uuid(), $1, 'ai_evaluate', 'm-a', 1, 100, 10, $2, $3, $4, $5, $6)`, [u, thought, lat, attempts, q, status]);
    await ins('ok', 1000, 1, 5, 2);
    await ins('ok', 3000, 2, 5, 2);
    await ins('upstream_error', 25000, 3, 0, 0);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/ai-usage' })).statusCode).toBeGreaterThanOrEqual(401);
    const res = await app.inject({ method: 'GET', url: '/v1/admin/ai-usage?group=user', headers: hdr });
    expect(res.statusCode).toBe(200);
    const row = res.json().groups[0];
    expect(row).toMatchObject({ group: 'a@example.com', requests: 3, ok: 2, failed: 1, tokens_in: 300, tokens_out: 30, thought_tokens: 10, credits: 1 });
    expect(row.p50_latency_ms).toBe(3000);
    expect(row.fallback_rate).toBeCloseTo(2 / 3);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/ai-usage?group=bogus', headers: hdr })).statusCode).toBe(400);
    const d = await app.inject({ method: 'GET', url: `/v1/admin/users/${u}`, headers: hdr });
    expect(d.json().tokens_30d).toMatchObject({ tokens_in: 300, thought_tokens: 10, requests: 3 });
    const list = await app.inject({ method: 'GET', url: `/v1/admin/users/${u}/ai-requests?status=ok&limit=1`, headers: hdr });
    expect(list.json()).toMatchObject({ has_more: true });
    expect(list.json().requests).toHaveLength(1);
  });
});
