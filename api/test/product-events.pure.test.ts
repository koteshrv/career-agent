import { describe, expect, it } from 'vitest';
import { cleanProps, scrub } from '../src/events';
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
