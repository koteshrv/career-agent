import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.SELFHOST = '1';
  process.env.TELEMETRY = 'off';
  process.env.AI_RETRIES = '0'; // a 429 goes straight to the back-off
  process.env.SELFHOST_DATA_DIR = `${process.env.TMPDIR || '/tmp'}/selfhost-enrich-${process.pid}-${Date.now()}`;
});

import app from '../src/app';
import { pool } from '../src/db';
import { bootSelfhost } from '../src/selfhost';
import { selfhost } from '../src/selfhost/env';
import { enrichIdle } from '../src/selfhost/enrich';

// A stub OpenAI-compatible server: chat completions answer the v2 fields (or 429), embeddings answer vectors.
let mode: 'ok' | '429' = 'ok';
const hits = { chat: 0, embed: 0 };
const stub = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/chat/completions') {
      hits.chat++;
      if (mode === '429') { res.statusCode = 429; return res.end('{"error":"slow down"}'); }
      const fields = { job_category: 'software_engineering', seniority: 'senior', tech_stack: ['Python', 'PostgreSQL'], cities: ['Bengaluru'], yoe_min: 5, remote_policy: 'hybrid', core_title: 'Backend Engineer' };
      return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(fields) }, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 120 } }));
    }
    if (req.url === '/v1/embeddings') {
      hits.embed++;
      const n = body.model === 'small' ? 512 : 768;
      return res.end(JSON.stringify({ data: body.input.map((_: string, index: number) => ({ index, embedding: Array.from({ length: n }, (_x, i) => ((i + index) % 5) / 5) })) }));
    }
    res.statusCode = 404; res.end('{}');
  });
});

const HOST = 'localhost:8080', PAGE = 'http://localhost:8080';
let cookie = '', base = '';
const call = (method: 'GET' | 'PUT' | 'POST', url: string, o: { body?: object; bearer?: string } = {}) => app.inject({
  method, url,
  headers: { host: HOST, ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : { origin: PAGE, cookie }), ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) },
  ...(method === 'GET' ? {} : { payload: JSON.stringify(o.body ?? {}) }),
});
const run = async () => { expect((await call('POST', '/v1/selfhost/enrichment/run')).statusCode).toBe(202); await enrichIdle(); };
const status = async () => (await call('GET', '/v1/selfhost/status')).json().enrichment;

beforeAll(async () => {
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(stub.address() as AddressInfo).port}/v1`;
  await bootSelfhost(app.log);
  await app.ready();
  cookie = String((await call('POST', '/v1/selfhost/login')).headers['set-cookie']).split(';')[0];
  for (let i = 1; i <= 5; i++) {
    await pool.query(`INSERT INTO jobs (id, job_fingerprint, company, title, url, status, raw_description, created_at)
      VALUES (gen_random_uuid(), $1, 'Acme', $2, $3, 'active', $4, now() - $5 * interval '1 minute')`,
      [`fp${i}`, `Backend Engineer ${i}`, `https://acme.example/${i}`, 'Build Python services on PostgreSQL. 5+ years. Bengaluru, hybrid.', i]);
  }
  expect((await call('PUT', '/v1/selfhost/ai', { body: { kind: 'openai_compat', base_url: base, model: 'stub-llm' } })).statusCode).toBe(200);
}, 30_000);
afterAll(() => { stub.close(); });

describe('self-host enrichment (batch-wise, off by default)', () => {
  it('defaults: off, batch 20, 200 a day, profile scope (no roles yet = nothing pending); PUT is cookie only', async () => {
    const g = (await call('GET', '/v1/selfhost/enrichment')).json();
    expect(g.enrich).toEqual({ enabled: false, batch_size: 20, daily_cap: 200, scope: 'profile' });
    expect(g.embed).toMatchObject({ enabled: false, kind: 'same', has_key: false, dims: 768 });
    expect(g.status).toMatchObject({ pending: 0, needs_roles: true, embed_pending: null, progress: null });
    expect((await call('PUT', '/v1/selfhost/enrichment', { bearer: selfhost!.token, body: { enrich: { enabled: true } } })).statusCode).toBe(403);
    expect((await call('PUT', '/v1/selfhost/enrichment', { body: { enrich: { batch_size: 0 } } })).statusCode).toBe(400);
    await run();
    expect(hits.chat).toBe(0); // off: no AI call at all
  });

  it('claims batches, writes the v2 fields (promoted columns too), stops at the daily cap', async () => {
    const put = await call('PUT', '/v1/selfhost/enrichment', { body: { enrich: { enabled: true, scope: 'all', batch_size: 2, daily_cap: 3 } } });
    expect(put.json().enrich).toEqual({ enabled: true, batch_size: 2, daily_cap: 3, scope: 'all' });
    await enrichIdle();
    await run();
    expect(hits.chat).toBe(3);
    const { rows } = await pool.query(`SELECT title, job_category, seniority, skills, cities, yoe_min, structured_metadata AS m FROM jobs WHERE structured_metadata ? 'enriched_at' ORDER BY title`);
    expect(rows.map((r) => r.title)).toEqual(['Backend Engineer 1', 'Backend Engineer 2', 'Backend Engineer 3']); // newest first
    expect(rows[0]).toMatchObject({ job_category: 'software_engineering', seniority: 'senior', skills: ['postgresql', 'python'], cities: ['Bengaluru'], yoe_min: 5 });
    expect(rows[0].m).toMatchObject({ schema_version: 2, enrich_model: 'stub-llm', remote_policy: 'hybrid' });
    expect(await status()).toMatchObject({ enabled: true, pending: 2, done_today: 3, daily_cap: 3, progress: null });
  });

  it('backs off on a 429, then resumes where it stopped', async () => {
    mode = '429';
    hits.chat = 0;
    await call('PUT', '/v1/selfhost/enrichment', { body: { enrich: { daily_cap: 50 } } }); // a settings change starts a run too
    await enrichIdle();
    let s = await status();
    expect(s.done_today).toBe(3);
    expect(s.progress).toMatchObject({ phase: 'waiting' });
    expect(Date.parse(s.progress.backoff_until)).toBeGreaterThan(Date.now());
    const before = hits.chat;
    await enrichIdle();
    // a tick during the back-off makes no call
    expect(hits.chat).toBe(before);
    mode = 'ok';
    await run(); // "Enrich pending jobs now" clears the back-off
    s = await status();
    expect(s).toMatchObject({ pending: 0, done_today: 5, progress: null });
  });

  it('embeddings: same endpoint as the AI, 768 dims, model label on every vector; a model change replaces them', async () => {
    let r = await call('PUT', '/v1/selfhost/enrichment', { body: { embed: { enabled: true, kind: 'same', model: 'stub-embed' } } });
    expect(r.json().embed).toMatchObject({ enabled: true, kind: 'same', model: 'stub-embed' });
    await enrichIdle();
    expect((await call('POST', '/v1/selfhost/embeddings/test')).json()).toMatchObject({ ok: true, model: 'openai_compat:stub-embed', dims: 768 });
    await run();
    let rows = (await pool.query('SELECT model, dims, vector_dims(embedding) AS n FROM job_embeddings')).rows;
    expect(rows).toHaveLength(5);
    expect(rows.every((x) => x.model === 'openai_compat:stub-embed' && x.dims === 768 && x.n === 768)).toBe(true);
    expect((await status()).embed_pending).toBe(0);

    await call('PUT', '/v1/selfhost/enrichment', { body: { embed: { model: 'stub-embed-2' } } });
    await enrichIdle();
    await run();
    rows = (await pool.query('SELECT DISTINCT model FROM job_embeddings')).rows;
    expect(rows).toEqual([{ model: 'openai_compat:stub-embed-2' }]); // never two models in the index

    await call('PUT', '/v1/selfhost/enrichment', { body: { embed: { model: 'small' } } });
    await enrichIdle();
    const t = (await call('POST', '/v1/selfhost/embeddings/test')).json();
    expect(t.ok).toBe(false);
    expect(t.error).toMatch(/returns 512 numbers per vector; CareerAgent stores 768/);
  });

  it('an embedding key of its own is sealed to its endpoint and never returned', async () => {
    const r = await call('PUT', '/v1/selfhost/enrichment', { body: { embed: { kind: 'openai_compat', base_url: base, model: 'stub-embed', api_key: 'sk-embed-secret' } } });
    expect(r.json().embed).toMatchObject({ kind: 'openai_compat', has_key: true });
    expect(r.body).not.toContain('sk-embed-secret');
    const stored = (await pool.query(`SELECT value FROM selfhost_state WHERE key = 'embed'`)).rows[0].value;
    expect(JSON.stringify(stored)).not.toContain('sk-embed-secret');
    // another endpoint without a new key drops it (security review M1)
    const moved = await call('PUT', '/v1/selfhost/enrichment', { body: { embed: { base_url: 'http://other.example/v1' } } });
    expect(moved.json().embed.has_key).toBe(false);
    await enrichIdle();
  });
});
