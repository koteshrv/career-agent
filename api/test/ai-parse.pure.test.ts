import { describe, expect, it } from 'vitest';

// parseEvaluations lives in src/saas/ai.ts, which imports the whole app: mock what it pulls in.
import { vi } from 'vitest';
const mockPool = { query: vi.fn(), on: vi.fn(), connect: vi.fn(), end: vi.fn() };
vi.mock('../src/db', () => ({ pool: mockPool, readPool: mockPool, bgPool: mockPool }));
vi.mock('../src/redis', () => ({ redis: { on: vi.fn(), status: 'ready', get: vi.fn(), set: vi.fn(), mget: vi.fn() }, checkRateLimit: vi.fn(async () => true) }));

describe('parseEvaluations accepts the shapes models return', async () => {
  const { parseEvaluations } = await import('../src/saas/ai');
  const row = { id: 'a', score: 72, verdict: 'PASS', reason: 'ok', matches: ['x'], gaps: [] };
  it('{"results": [...]}', () => expect(parseEvaluations(JSON.stringify({ results: [row] }), ['a'])).toHaveLength(1));
  it('a bare list', () => expect(parseEvaluations(JSON.stringify([row]), ['a'])[0].score).toBe(72));
  it('a fenced bare list', () => expect(parseEvaluations('```json\n' + JSON.stringify([row]) + '\n```', ['a'])).toHaveLength(1));
  it('another list name, ignoring unknown ids', () => expect(parseEvaluations(JSON.stringify({ evaluations: [row, { ...row, id: 'zzz' }] }), ['a'])).toHaveLength(1));
  it('still rejects text with nothing usable', () => expect(() => parseEvaluations('{"results": []}', ['a'])).toThrow('no usable evaluations'));
});

describe('parseMappings accepts the object and the bare list', async () => {
  const { parseMappings } = await import('../src/saas/ai');
  const list = [{ i: 0, key: 'email', shape: 'text' }, { i: 1, key: 'noticeDays' }];
  it('{"mappings": [...]}', () => expect(parseMappings(JSON.stringify({ mappings: list }), 2)[0]).toEqual({ key: 'email', shape: 'text' }));
  it('a bare list (Gemini Flash-Lite)', () => expect(parseMappings(JSON.stringify(list), 2)[1]).toEqual({ key: 'noticeDays' }));
});
