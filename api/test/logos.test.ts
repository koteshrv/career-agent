import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { setLogoFetchOverride } from '../src/logos';

const { default: app } = await import('../src/app');

const samplePng = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d450000000049454e44ae426082', 'hex');

describe('GET /v1/logos/:company (DB integration)', () => {
  beforeAll(async () => {
    await app.ready();
    // Ensure table exists in throwaway test db
    await pool.query(`
      CREATE TABLE IF NOT EXISTS company_logos (
        company_key VARCHAR(120) PRIMARY KEY,
        content_type VARCHAR(64),
        bytes BYTEA,
        fetched_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        not_found BOOLEAN NOT NULL DEFAULT FALSE
      )
    `);
    await pool.query('DELETE FROM company_logos');
  });

  afterAll(() => {
    setLogoFetchOverride(undefined);
  });

  it('serves cached logo with 30-day Cache-Control and ETag', async () => {
    const key = 'razorpay';
    await pool.query(
      `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
       VALUES ($1, 'image/png', $2, NOW(), FALSE)
       ON CONFLICT (company_key) DO UPDATE SET bytes = EXCLUDED.bytes`,
      [key, samplePng]
    );

    const res = await app.inject({ method: 'GET', url: '/v1/logos/razorpay' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('public, max-age=2592000, immutable');
    expect(res.headers['etag']).toBeDefined();
    expect(res.rawPayload).toEqual(samplePng);

    // ETag 304 Not Modified
    const etag = res.headers['etag'] as string;
    const notMod = await app.inject({
      method: 'GET',
      url: '/v1/logos/razorpay',
      headers: { 'if-none-match': etag },
    });
    expect(notMod.statusCode).toBe(304);
  });

  it('normalises company param (lower and trim)', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/logos/%20%20Razorpay%20%20' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
  });

  it('serves 404 for negative-cached company without hitting network', async () => {
    const key = 'missing-co';
    await pool.query(
      `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
       VALUES ($1, NULL, NULL, NOW(), TRUE)
       ON CONFLICT (company_key) DO UPDATE SET not_found = TRUE`,
      [key]
    );

    const res = await app.inject({ method: 'GET', url: '/v1/logos/missing-co' });
    expect(res.statusCode).toBe(404);
  });

  it('resolves domain from jobs table and caches fetched logo', async () => {
    const jobId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, apply_url, raw_description, status, is_flagged)
       VALUES ($1, $2, 'Example Direct', 'Engineer', 'https://boards.greenhouse.io/acme', 'https://example.com/apply', 'desc', 'active', false)`,
      [jobId, `fp-${jobId}`]
    );

    let fetchCount = 0;
    setLogoFetchOverride(async (url) => {
      fetchCount++;
      if (String(url).startsWith('https://example.com/')) {
        return new Response(samplePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    });

    const res = await app.inject({ method: 'GET', url: '/v1/logos/example%20direct' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(fetchCount).toBeGreaterThanOrEqual(1);

    // Second call should hit DB cache and not invoke fetchOverride again
    const beforeCount = fetchCount;
    const resCached = await app.inject({ method: 'GET', url: '/v1/logos/example%20direct' });
    expect(resCached.statusCode).toBe(200);
    expect(fetchCount).toBe(beforeCount);
  });

  it('consults company_domains table first before jobs table', async () => {
    const key = 'custom-corp';
    await pool.query(
      `INSERT INTO company_domains (company_key, domain, source)
       VALUES ($1, 'example.com', 'manual')
       ON CONFLICT (company_key) DO UPDATE SET domain = EXCLUDED.domain`,
      [key]
    );

    let requestedHost = '';
    setLogoFetchOverride(async (url) => {
      const parsed = new URL(String(url));
      requestedHost = parsed.hostname;
      if (parsed.hostname === 'example.com') {
        return new Response(samplePng, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    });

    const res = await app.inject({ method: 'GET', url: '/v1/logos/custom-corp' });
    expect(res.statusCode).toBe(200);
    expect(requestedHost).toBe('example.com');
  });
});

