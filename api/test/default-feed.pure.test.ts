import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPool, mockDB, state } = vi.hoisted(() => {
  const state = { dbReadImpl: null as null | (() => Promise<any>) };
  const mockPool = {
    query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    on: vi.fn(),
    connect: vi.fn(async () => ({ query: vi.fn(async () => ({ rows: [] })), release: vi.fn() })),
    end: vi.fn(),
  };
  const mockStatement = {
    bind: vi.fn().mockReturnThis(),
    all: vi.fn(async () => {
      if (state.dbReadImpl) return await state.dbReadImpl();
      return { results: [] };
    }),
    first: vi.fn(async () => null),
    run: vi.fn(async () => ({ success: true, meta: { changes: 0 } })),
  };
  const mockDB = {
    read: vi.fn(() => mockStatement),
    prepare: vi.fn(() => mockStatement),
    batch: vi.fn(),
  };
  return { mockPool, mockDB, state };
});

vi.mock('../src/db', () => ({
  pool: mockPool,
  readPool: mockPool,
  bgPool: mockPool,
  DB: mockDB,
}));

vi.mock('../src/redis', () => ({
  redis: { on: vi.fn(), status: 'ready', get: vi.fn(), set: vi.fn(), mget: vi.fn() },
  checkRateLimit: vi.fn(async () => true),
}));

import app, {
  defaultFeed,
  DEFAULT_FEED_CACHE,
  resetStaleFeedFallback,
  isDbTimeoutOrConnError,
  isConnectionError,
} from '../src/app';
import { resetWarm } from '../src/warm';

describe('DEFAULT_FEED_CACHE header and 503 error handling', () => {
  it('has the expected edge-cacheable header directives with stale-while-revalidate and stale-if-error', () => {
    expect(DEFAULT_FEED_CACHE).toBe(
      'public, max-age=60, s-maxage=300, stale-while-revalidate=600, stale-if-error=86400'
    );
  });

  it('correctly classifies statement timeouts (57014) and connection errors', () => {
    expect(isDbTimeoutOrConnError({ code: '57014' })).toBe(true);
    expect(isDbTimeoutOrConnError({ code: 'ECONNREFUSED' })).toBe(true);
    expect(isDbTimeoutOrConnError({ code: 'ETIMEDOUT' })).toBe(true);
    expect(isDbTimeoutOrConnError({ code: '08006' })).toBe(true);
    expect(isDbTimeoutOrConnError(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isDbTimeoutOrConnError({ code: '42P01' })).toBe(false);
    expect(isDbTimeoutOrConnError(null)).toBe(false);
  });
});

describe('GET /v1/jobs/default routing and cache behavior', () => {
  beforeEach(() => {
    resetWarm();
    resetStaleFeedFallback();
    state.dbReadImpl = null;
  });

  it('serves worldwide feed (country null) with edge-cacheable header even when CF-IPCountry is present', async () => {
    state.dbReadImpl = async () => ({
      results: [
        { id: '1', company: 'Global Corp', title: 'Worldwide Engineer', country_code: 'US', group_id: null },
      ],
    });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs/default',
      headers: { 'cf-ipcountry': 'IN' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe(DEFAULT_FEED_CACHE);
    const body = res.json();
    expect(body.country).toBeNull();
    expect(body.country_source).toBeNull();
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0].title).toBe('Worldwide Engineer');
  });

  it('serves country-specific feed when explicit ?country=XX is provided and echoes country and country_source', async () => {
    state.dbReadImpl = async () => ({
      results: [
        { id: '2', company: 'US Corp', title: 'US Engineer', country_code: 'US', group_id: null },
      ],
    });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs/default?country=US',
      headers: { 'cf-ipcountry': 'IN' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe(DEFAULT_FEED_CACHE);
    const body = res.json();
    expect(body.country).toBe('US');
    expect(body.country_source).toBe('request');
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0].title).toBe('US Engineer');
  });

  it('anywhere=1 overrides ?country= to serve worldwide feed', async () => {
    state.dbReadImpl = async () => ({
      results: [
        { id: '3', company: 'Any Corp', title: 'Anywhere Engineer', country_code: null, group_id: null },
      ],
    });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs/default?country=US&anywhere=1',
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe(DEFAULT_FEED_CACHE);
    const body = res.json();
    expect(body.country).toBeNull();
    expect(body.country_source).toBeNull();
  });
});

describe('defaultFeed in-process stale fallback on DB failures', () => {
  beforeEach(() => {
    resetWarm();
    resetStaleFeedFallback();
    state.dbReadImpl = null;
  });

  it('serves stale fallback when DB query times out with SQLSTATE 57014', async () => {
    let callCount = 0;
    state.dbReadImpl = async () => {
      callCount++;
      if (callCount === 1) {
        return {
          results: [{ id: 'good-1', company: 'Acme', title: 'Backend Dev', country_code: null, group_id: null }],
        };
      }
      const err: any = new Error('canceling statement due to statement timeout');
      err.code = '57014';
      throw err;
    };

    // First call succeeds and warms cache + stale fallback
    const first = await defaultFeed(null);
    expect(first).toHaveLength(1);
    expect(first[0].id).toBe('good-1');

    // Invalidate warmCached so the next call hits the DB loader again
    resetWarm();

    // Second call fails with 57014 -> should return last good result
    const second = await defaultFeed(null);
    expect(second).toHaveLength(1);
    expect(second[0].id).toBe('good-1');

    // Also verify via HTTP injection: 200 with DEFAULT_FEED_CACHE
    const res = await app.inject({ method: 'GET', url: '/v1/jobs/default' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe(DEFAULT_FEED_CACHE);
    expect(res.json().jobs[0].id).toBe('good-1');
  });

  it('serves stale fallback when DB fails with connection error (ECONNREFUSED)', async () => {
    let callCount = 0;
    state.dbReadImpl = async () => {
      callCount++;
      if (callCount === 1) {
        return {
          results: [{ id: 'good-conn', company: 'Acme', title: 'SRE', country_code: null, group_id: null }],
        };
      }
      const err: any = new Error('connect ECONNREFUSED 127.0.0.1:5432');
      err.code = 'ECONNREFUSED';
      throw err;
    };

    const first = await defaultFeed(null);
    expect(first[0].id).toBe('good-conn');

    resetWarm();

    const second = await defaultFeed(null);
    expect(second[0].id).toBe('good-conn');
  });

  it('throws 57014 when there is no prior good result, resulting in 503 {code: busy} with Cache-Control: no-store', async () => {
    state.dbReadImpl = async () => {
      const err: any = new Error('canceling statement due to statement timeout');
      err.code = '57014';
      throw err;
    };

    await expect(defaultFeed(null)).rejects.toMatchObject({ code: '57014' });

    const res = await app.inject({ method: 'GET', url: '/v1/jobs/default' });
    expect(res.statusCode).toBe(503);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['retry-after']).toBe('5');
    expect(res.json()).toMatchObject({ code: 'busy' });
  });

  it('connection error on cold start results in 503 {error: read_only} with Cache-Control: no-store', async () => {
    state.dbReadImpl = async () => {
      const err: any = new Error('connect ECONNREFUSED 127.0.0.1:5432');
      err.code = 'ECONNREFUSED';
      throw err;
    };

    await expect(defaultFeed(null)).rejects.toMatchObject({ code: 'ECONNREFUSED' });

    const res = await app.inject({ method: 'GET', url: '/v1/jobs/default' });
    expect(res.statusCode).toBe(503);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['retry-after']).toBe('30');
    expect(res.json()).toMatchObject({ error: 'read_only' });
  });

  it('maintains distinct fallbacks per country key', async () => {
    state.dbReadImpl = async () => {
      return {
        results: [{ id: 'us-job', company: 'US Co', title: 'US Job', country_code: 'US', group_id: null }],
      };
    };

    await defaultFeed('US');

    state.dbReadImpl = async () => {
      const err: any = new Error('canceling statement due to statement timeout');
      err.code = '57014';
      throw err;
    };

    resetWarm();

    // US feed has fallback
    const usResult = await defaultFeed('US');
    expect(usResult[0].id).toBe('us-job');

    // Worldwide feed has no fallback yet -> throws
    await expect(defaultFeed(null)).rejects.toMatchObject({ code: '57014' });
  });
});
