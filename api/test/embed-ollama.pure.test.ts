import { afterEach, describe, expect, it, vi } from 'vitest';

// Fully mocked: no database, no Redis, no network.
vi.mock('../src/db', () => ({ pool: { query: vi.fn() }, bgPool: { query: vi.fn(), connect: vi.fn() } }));
vi.mock('../src/saas/caps', () => ({ aiPaused: vi.fn(), costUsd: vi.fn(), DAY_START: '', embedDailyMax: () => 0, embedBudgetExempt: () => false }));
vi.mock('../src/redis', () => ({ redis: { mget: vi.fn(), set: vi.fn() } }));

import { EMBED_DIMS, embedModel, embedTexts } from '../src/saas/embed';

const vec = () => new Array(EMBED_DIMS).fill(0.1);
let bodies: any[] = [];
let headers: any[] = [];
const ok = (async (_u: any, init: any) => {
  const b = JSON.parse(init.body); bodies.push(b); headers.push(init.headers);
  return Response.json({ embeddings: b.input.map(vec) });
}) as typeof fetch;

afterEach(() => { vi.unstubAllEnvs(); bodies = []; headers = []; });

describe('EMBED_PROVIDER=ollama', () => {
  it('batches, prefixes by kind, sends the token and reports the ollama model', async () => {
    vi.stubEnv('EMBED_PROVIDER', 'ollama'); vi.stubEnv('OLLAMA_URL', 'http://ollama:11434/'); vi.stubEnv('OLLAMA_TOKEN', 'tok'); vi.stubEnv('OLLAMA_EMBED_BATCH', '2');
    const out = await embedTexts(['a', 'b', 'c'], undefined, { fetchImpl: ok }, 'query');
    expect(out.model).toBe('nomic-embed-text');
    expect(embedModel()).toBe('nomic-embed-text');
    expect(out.vectors).toHaveLength(3);
    expect(bodies.map((b) => b.input)).toEqual([['search_query: a', 'search_query: b'], ['search_query: c']]);
    expect(bodies[0]).toMatchObject({ model: 'nomic-embed-text', truncate: true });
    expect(headers[0].authorization).toBe('Bearer tok');
    await embedTexts(['d'], undefined, { fetchImpl: ok });
    expect(bodies[2].input).toEqual(['search_document: d']);
  });

  it('throws on a wrong dimension, without EMBED_FALLBACK', async () => {
    vi.stubEnv('EMBED_PROVIDER', 'ollama'); vi.stubEnv('OLLAMA_URL', 'http://ollama:11434');
    const bad = (async () => Response.json({ embeddings: [[1, 2, 3]] })) as typeof fetch;
    await expect(embedTexts(['a'], undefined, { fetchImpl: bad })).rejects.toThrow('unexpected shape');
  });

  it('defaults to Gemini when unset', () => {
    expect(embedModel()).toBe('gemini-embedding-2');
  });
});
