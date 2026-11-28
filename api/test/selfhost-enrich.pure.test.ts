import { describe, expect, it } from 'vitest';
import { AiCallFailed } from '../src/ai';
import { EmbedError, embedLabel, embedderFor, extractionPrompt, normalizeMetadata } from '../src/selfhost/enrich';

const vec = (n = 768) => Array.from({ length: n }, (_, i) => (i % 7) / 7);
type Call = { url: string; headers: Record<string, string>; body: any };
const stub = (reply: (c: Call) => { status?: number; body: unknown }) => {
  const calls: Call[] = [];
  const f = (async (url: any, init: any) => {
    const c = { url: String(url), headers: init.headers, body: JSON.parse(init.body) };
    calls.push(c);
    const r = reply(c);
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { f, calls };
};

describe('selfhost enrichment: the seeder v2 contract', () => {
  it('normalizes untrusted model output to v2 keys and types', () => {
    const now = new Date('2026-11-28T10:00:00Z');
    const m = normalizeMetadata({
      job_category: 'Software Engineering', seniority: 'SENIOR', remote_policy: 'hybrid', yoe_min: '5', yoe_max: -2,
      tech_stack: ['Python', 'python', 'Go', 7, null], cities: 'Bengaluru', salary_min: 30.555, currency: 'inr',
      location_country: 'in', is_expired: 'false', core_title: '  Backend   Engineer ', extra_key: 'dropped', shift: 'graveyard',
    }, 'stub-model', now);
    expect(m).toMatchObject({
      job_category: 'software_engineering', seniority: 'senior', remote_policy: 'hybrid', yoe_min: 5, yoe_max: null,
      tech_stack: ['Python', 'Go', '7'], cities: ['Bengaluru'], salary_min: 30.56, currency: 'INR', location_country: 'IN',
      is_expired: false, core_title: 'Backend Engineer', shift: null, schema_version: 2, enriched_at: now.toISOString(), enrich_model: 'stub-model',
    });
    expect(m).not.toHaveProperty('extra_key');
    expect(normalizeMetadata({ batch_id: 0 }, 'm')).toEqual({});
    expect(normalizeMetadata({ tech_stack: [], is_expired: false }, 'm')).toEqual({});
    expect(normalizeMetadata('nope', 'm')).toEqual({});
  });

  it('the prompt carries the spec, then the posting as data, capped', () => {
    const p = extractionPrompt('Acme', 'SRE', 'x'.repeat(20_000));
    expect(p).toMatch(/^Extract job facts as ONE JSON object only/);
    expect(p).toContain('job_category: software_engineering|data_ai');
    expect(p.indexOf('Company: Acme')).toBeGreaterThan(p.indexOf('Rules:'));
    expect(p.match(/x+/g)!.sort((a, b) => b.length - a.length)[0].length).toBe(10_000);
  });
});

describe('selfhost embeddings: 768 dims, one label per model', () => {
  it('Gemini: batchEmbedContents at outputDimensionality 768 with the key header; hosted label', async () => {
    const { f, calls } = stub((c) => ({ body: { embeddings: c.body.requests.map(() => ({ values: vec() })) } }));
    const e = embedderFor({ kind: 'gemini', model: 'gemini-embedding-2', api_key: 'gk' }, f);
    expect(e.label).toBe('gemini-embedding-2');
    expect((await e.embed(['a', 'b'], 'document')).map((v) => v.length)).toEqual([768, 768]);
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents');
    expect(calls[0].headers['x-goog-api-key']).toBe('gk');
    expect(calls[0].body.requests[0]).toMatchObject({ model: 'models/gemini-embedding-2', outputDimensionality: 768 });
  });

  it('OpenAI-compatible asks for dimensions 768, retries without when the server refuses the field, keeps index order', async () => {
    let refused = false;
    const { f, calls } = stub((c) => {
      if (c.body.dimensions && !refused) { refused = true; return { status: 400, body: 'unknown field: dimensions' }; }
      return { body: { data: c.body.input.map((_: string, i: number) => ({ index: c.body.input.length - 1 - i, embedding: vec() })).reverse() } };
    });
    const e = embedderFor({ kind: 'openai_compat', base_url: 'http://box:1234/v1/', model: 'nomic', api_key: 'k' }, f);
    expect(e.label).toBe('openai_compat:nomic');
    expect(await e.embed(['a', 'b', 'c'], 'query')).toHaveLength(3);
    expect(calls.map((c) => [c.url, c.body.dimensions])).toEqual([['http://box:1234/v1/embeddings', 768], ['http://box:1234/v1/embeddings', undefined]]);
    expect(calls[0].headers.authorization).toBe('Bearer k');
  });

  it('Ollama: /api/embed with the nomic task prefix', async () => {
    const { f, calls } = stub((c) => ({ body: { embeddings: c.body.input.map(() => vec()) } }));
    const e = embedderFor({ kind: 'ollama', base_url: 'http://host.docker.internal:11434', model: 'nomic-embed-text' }, f);
    await e.embed(['job'], 'query');
    expect(calls[0].url).toBe('http://host.docker.internal:11434/api/embed');
    expect(calls[0].body.input).toEqual(['search_query: job']);
    expect(e.label).toBe('ollama:nomic-embed-text');
  });

  it('refuses another vector size with a plain message; a 429 is rate_limited', async () => {
    const e = embedderFor({ kind: 'ollama', base_url: 'http://o', model: 'mxbai-embed-large' }, stub(() => ({ body: { embeddings: [vec(1024)] } })).f);
    await expect(e.embed(['x'], 'document')).rejects.toThrow(/returns 1024 numbers per vector; CareerAgent stores 768/);
    await expect(e.embed(['x'], 'document')).rejects.toBeInstanceOf(EmbedError);
    const limited = embedderFor({ kind: 'openai_compat', base_url: 'http://o/v1', model: 'm' }, stub(() => ({ status: 429, body: 'slow down' })).f);
    await expect(limited.embed(['x'], 'document')).rejects.toBeInstanceOf(AiCallFailed);
    expect(embedLabel({ kind: 'gemini', model: 'text-embedding-004' })).toBe('text-embedding-004');
  });
});
