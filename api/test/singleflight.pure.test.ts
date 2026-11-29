import { describe, expect, it, vi } from 'vitest';

import { singleFlight } from '../src/saas/singleflight';

describe('singleFlight', () => {
  it('shares one run between concurrent callers, then runs again after it settles', async () => {
    const flights = new Map<string, Promise<unknown>>();
    const run = vi.fn(async () => { await new Promise((r) => setTimeout(r, 20)); return Math.random(); });
    const [a, b] = await Promise.all([singleFlight(flights, 'k', run), singleFlight(flights, 'k', run)]);
    expect(a).toBe(b);
    expect(run).toHaveBeenCalledTimes(1);
    expect(flights.size).toBe(0);
    await singleFlight(flights, 'k', run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps different keys apart and does not cache errors', async () => {
    const flights = new Map<string, Promise<unknown>>();
    const boom = vi.fn(async () => { throw new Error('x'); });
    await expect(Promise.all([singleFlight(flights, 'a', boom), singleFlight(flights, 'a', boom)])).rejects.toThrow('x');
    expect(boom).toHaveBeenCalledTimes(1);
    expect(flights.size).toBe(0);
    expect(await singleFlight(flights, 'a', async () => 1)).toBe(1);
    expect(await singleFlight(flights, 'b', async () => 2)).toBe(2);
  });
});
