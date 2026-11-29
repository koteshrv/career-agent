import { describe, expect, it } from 'vitest';
import { cleanProps, scrub, visitorFromHeaders, visitorFromRequest } from '../src/events';
import { recordResponse, snapshot } from '../src/apiMetrics';

describe('scrub', () => {
  it('strips emails, query strings, fragments and tokens', () => {
    expect(scrub('fail for a.b@x.com at /jobs?q=secret&t=1 #frag', 200)).not.toMatch(/@|secret/);
    expect(scrub('https://x.io/a/b?token=abc#h', 200)).toBe('https://x.io/a/b');
    expect(scrub('bad abcdefghijklmnopqrstuvwxyz0123', 200)).toBe('bad [token]');
  });
});

describe('cleanProps', () => {
  it('keeps short scalars, drops objects and oversize', () => {
    expect(cleanProps({ a: 'x', b: 2, c: true, d: { z: 1 }, e: [1] })).toEqual({ a: 'x', b: 2, c: true });
    expect(cleanProps({ a: 'ab '.repeat(33), b: 'ab '.repeat(33), c: 'ab '.repeat(33), d: 'ab '.repeat(33), e: 'ab '.repeat(33),
      f: 'ab '.repeat(33), g: 'ab '.repeat(33), h: 'ab '.repeat(33), i: 'ab '.repeat(33), j: 'ab '.repeat(33) })).toEqual({});
  });
});

describe('visitor header parsing', () => {
  it('validates UUID for visitor id', () => {
    const valid = '123e4567-e89b-12d3-a456-426614174000';
    expect(visitorFromRequest({ 'x-visitor-id': valid }).visitorId).toBe(valid);
    expect(visitorFromRequest({ 'x-visitor-id': valid.toUpperCase() }).visitorId).toBe(valid);
    expect(visitorFromRequest({ headers: { 'x-visitor-id': `  ${valid}  ` } }).visitorId).toBe(valid);

    // Invalid UUIDs should produce null
    expect(visitorFromRequest({ 'x-visitor-id': '' }).visitorId).toBeNull();
    expect(visitorFromRequest({ 'x-visitor-id': 'not-a-uuid' }).visitorId).toBeNull();
    expect(visitorFromRequest({ 'x-visitor-id': '123e4567e89b12d3a456426614174000' }).visitorId).toBeNull(); // missing hyphens
    expect(visitorFromRequest({ 'x-visitor-id': '123e4567-e89b-12d3-a456-42661417400g' }).visitorId).toBeNull(); // invalid char 'g'
    expect(visitorFromRequest({ 'x-visitor-id': `${valid}-extra` }).visitorId).toBeNull();
    expect(visitorFromRequest({}).visitorId).toBeNull();
    expect(visitorFromRequest(null).visitorId).toBeNull();
  });

  it('validates country code and discards XX and T1', () => {
    expect(visitorFromHeaders({ 'cf-ipcountry': 'US' }).country).toBe('US');
    expect(visitorFromHeaders({ 'cf-ipcountry': 'in' }).country).toBe('IN');
    expect(visitorFromHeaders({ 'cf-ipcountry': 'GB ' }).country).toBe('GB');

    // Unknown or Tor non-countries must be null
    expect(visitorFromHeaders({ 'cf-ipcountry': 'XX' }).country).toBeNull();
    expect(visitorFromHeaders({ 'cf-ipcountry': 'xx' }).country).toBeNull();
    expect(visitorFromHeaders({ 'cf-ipcountry': 'T1' }).country).toBeNull();
    expect(visitorFromHeaders({ 'cf-ipcountry': 't1' }).country).toBeNull();

    // Invalid format
    expect(visitorFromHeaders({ 'cf-ipcountry': 'USA' }).country).toBeNull();
    expect(visitorFromHeaders({ 'cf-ipcountry': 'U' }).country).toBeNull();
    expect(visitorFromHeaders({ 'cf-ipcountry': '12' }).country).toBeNull();
    expect(visitorFromHeaders({ 'cf-ipcountry': '' }).country).toBeNull();
    expect(visitorFromHeaders({}).country).toBeNull();
  });

  it('cleans region and city, strips control characters, clamps to 64 chars, and nulls empty', () => {
    const res = visitorFromRequest({
      headers: {
        'cf-region': 'California\x00\x1f\x7f',
        'cf-ipcity': ' San Francisco\t\n ',
      },
    });
    expect(res.region).toBe('California');
    expect(res.city).toBe('San Francisco');

    // Long strings clamped to 64 characters
    const longRegion = 'R'.repeat(100);
    const longCity = 'C'.repeat(100);
    const clamped = visitorFromHeaders({ 'cf-region': longRegion, 'cf-ipcity': longCity });
    expect(clamped.region).toBe('R'.repeat(64));
    expect(clamped.city).toBe('C'.repeat(64));

    // Control-char-only or whitespace-only should become null
    const empty = visitorFromHeaders({
      'cf-region': '   \x00\x1f\x7f  ',
      'cf-ipcity': '',
    });
    expect(empty.region).toBeNull();
    expect(empty.city).toBeNull();
  });

  it('handles case-insensitive headers and array values', () => {
    const res = visitorFromHeaders({
      'CF-IPCountry': ['FR'],
      'X-Visitor-Id': ['123e4567-e89b-12d3-a456-426614174000'],
      'CF-Region': ['Ile-de-France'],
      'CF-IPCity': ['Paris'],
    });
    expect(res).toEqual({
      visitorId: '123e4567-e89b-12d3-a456-426614174000',
      country: 'FR',
      region: 'Ile-de-France',
      city: 'Paris',
    });
  });
});

describe('api metrics', () => {
  it('aggregates per route over the window and ages old buckets out', () => {
    const t = Date.UTC(2030, 0, 1, 12, 0, 0);
    for (let i = 0; i < 20; i++) recordResponse('GET /a', 200, i < 19 ? 8 : 800, t);
    recordResponse('GET /a', 404, 8, t);
    recordResponse('GET /a', 500, 8, t);
    recordResponse('GET /b', 200, 30, t - 40 * 60_000);
    const s = snapshot(15, t + 1000);
    expect(s.routes).toHaveLength(1);
    expect(s.routes[0]).toMatchObject({ route: 'GET /a', count: 22, errors4xx: 1, errors5xx: 1, p50_ms: 10, p95_ms: 10 });
    expect(snapshot(60, t + 1000).routes.map((r) => r.route).sort()).toEqual(['GET /a', 'GET /b']);
    expect(snapshot(15, t + 6 * 3600_000).totals.count).toBe(0); // rolled out of the window
  });
});
