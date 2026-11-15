import { describe, expect, it, vi } from 'vitest';

const mockPool = { query: vi.fn(), on: vi.fn(), connect: vi.fn(), end: vi.fn() };
vi.mock('../src/db', () => ({ pool: mockPool, readPool: mockPool, bgPool: mockPool }));

describe('cron run status', async () => {
  const { settle, isTimeout, withStage } = await import('../src/cronRuns');
  const store = (o = {}) => ({ stage: '', errors: 0, timeouts: 0, first: null as string | null, ...o });

  it('detects a statement timeout by SQLSTATE or message', () => {
    expect(isTimeout({ code: '57014' })).toBe(true);
    expect(isTimeout(new Error('canceling statement due to statement timeout'))).toBe(true);
    expect(isTimeout(new Error('boom'))).toBe(false);
  });
  it('ok / error / timeout', () => {
    expect(settle(store(), undefined, { sent: 3 }, false)).toMatchObject({ status: 'ok', error: null, stats: { sent: 3 } });
    expect(settle(store({ stage: 'x' }), new Error('boom'), undefined, true)).toMatchObject({ status: 'error', error: 'boom [stage: x]' });
    const t = settle(store({ stage: 'alerts.stage1' }), Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }), undefined, true);
    expect(t.status).toBe('timeout');
    expect(t.error).toContain('[stage: alerts.stage1]');
  });
  it('a swallowed per-user timeout still makes the run a timeout and is counted', () => {
    const r = settle(store({ errors: 2, timeouts: 1, first: 'u1 failed [stage: match.stage1]' }), undefined, {}, false);
    expect(r).toMatchObject({ status: 'timeout', error: 'u1 failed [stage: match.stage1]', stats: { errors: 2, timeouts: 1 } });
    expect(settle(store({ errors: 1, first: 'x' }), undefined, {}, false).status).toBe('ok'); // non-timeout survivable errors keep the run ok
  });
  it('withStage tags the rejection with the innermost stage', async () => {
    const e = await withStage('outer', withStage('inner', Promise.reject(new Error('x')))).catch((x) => x);
    expect(e.cronStage).toBe('inner');
  });
});
