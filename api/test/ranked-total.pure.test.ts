import { describe, expect, it, vi } from 'vitest';

const mockPool = vi.hoisted(() => ({ query: vi.fn(), on: vi.fn(), connect: vi.fn(), end: vi.fn() }));
vi.mock('../src/db', () => ({ pool: mockPool, readPool: mockPool, bgPool: mockPool }));
vi.mock('../src/redis', () => ({ redis: { on: vi.fn(), status: 'ready', get: vi.fn(), set: vi.fn(), mget: vi.fn() }, checkRateLimit: vi.fn(async () => true) }));

// Contract: the stored list's `total` is the size of the whole filtered list (one row per job group, counted after the same
// DISTINCT ON the page is cut from), so it is never below the rows served across pages.
describe('rankedPage total', () => {
  it('counts the deduplicated, filtered list in the same query the page comes from', async () => {
    const { rankedPage } = await import('../src/saas/matching');
    mockPool.query.mockResolvedValueOnce({ rows: [{ id: 'a', sim: null, n: 61 }, { id: 'b', sim: 0.5, n: 61 }, { id: 'c', sim: null, n: 61 }] });
    const r = await rankedPage('u', { skills: [], excludes: [], target_roles: [], preferred_cities: [] } as any, {} as any, 0, 2, 3);
    const sql = String(mockPool.query.mock.calls[0][0]);
    expect(sql).toMatch(/count\(\*\) OVER \(\)::int AS n FROM best/);
    expect(sql).not.toMatch(/LIMIT \d+\s*\)\s*SELECT/); // not counted after a cap
    expect(r.total).toBe(61);
    expect(r.ids).toEqual(['a', 'b']);
    expect(r.has_more).toBe(true);
  });
  it('an empty first page is total 0, an empty later page is unknown (null), never a smaller number', async () => {
    const { rankedPage } = await import('../src/saas/matching');
    mockPool.query.mockResolvedValue({ rows: [] });
    expect((await rankedPage('u', { skills: [], excludes: [], target_roles: [], preferred_cities: [] } as any, {} as any, 0, 20, 3)).total).toBe(0);
    expect((await rankedPage('u', { skills: [], excludes: [], target_roles: [], preferred_cities: [] } as any, {} as any, 40, 20, 3)).total).toBeNull();
  });
});
