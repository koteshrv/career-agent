import { describe, expect, it, vi } from 'vitest';

const mockPool = { query: vi.fn(), on: vi.fn(), connect: vi.fn(), end: vi.fn() };
vi.mock('../src/db', () => ({ pool: mockPool, readPool: mockPool, bgPool: mockPool }));
vi.mock('../src/redis', () => ({ redis: { on: vi.fn(), status: 'ready', get: vi.fn(), set: vi.fn(), mget: vi.fn() }, checkRateLimit: vi.fn(async () => true) }));

describe('ai cost maths, classification and settings', async () => {
  const pricing = await import('../src/saas/aiPricing');
  const settings = await import('../src/saas/costSettings');
  const summary = await import('../src/saas/adminCostSummary');
  const { fold } = await import('../src/saas/adminAiCost');
  const { estimateCost, classifyAi, seedPrices, featureLabel, blankPrice } = pricing;
  const prices = { ...seedPrices(), 'my-model': { ...blankPrice(), in_per_m: 1, out_per_m: 4, thinking_per_m: 2 }, 'set-me': blankPrice() };

  it('estimates tokens x price, thinking at the output rate unless set, null for an unpriced model', () => {
    expect(estimateCost(prices, 'gemini-2.5-flash', 1_000_000, 1_000_000, 1_000_000)).toBeCloseTo(0.3 + 2.5 + 2.5);
    expect(estimateCost(prices, 'my-model', 1_000_000, 1_000_000, 1_000_000)).toBeCloseTo(1 + 4 + 2);
    expect(estimateCost(prices, 'gemma-4-31b-it', 5e6, 5e6, 5e6)).toBe(0); // free, not unknown
    expect(estimateCost(prices, 'set-me', 10, 10, 10)).toBeNull();
    expect(estimateCost(prices, 'never-heard-of', 10, 10, 0)).toBeNull();
    expect(estimateCost(prices, null, 0, 0, 0)).toBe(0);
  });
  it('seeds defaults with the source and date in the note', () => {
    expect(seedPrices()['gemini-3.5-flash-lite']).toMatchObject({ in_per_m: 0.3, out_per_m: 2.5, thinking_per_m: null, currency: 'USD' });
    expect(seedPrices()['gemini-3.5-flash-lite'].note).toMatch(/ai\.google\.dev.*2026-11-15/);
  });
  it('classifies ai rows', () => {
    expect(classifyAi('u1', 'ai_tailor')).toBe('user_ops');
    expect(classifyAi('u1', 'background_match')).toBe('other_system');
    expect(classifyAi(null, 'embed')).toBe('enrichment');
    expect(classifyAi(null, 'enrich_company')).toBe('enrichment');
    expect(classifyAi(null, 'jd-facts')).toBe('enrichment');
    expect(classifyAi(null, 'anything_else')).toBe('enrichment');
    expect(featureLabel('background_match')).toBe('Job ranking (background)');
  });
  it('fold: scope split, null cost for an unpriced model', () => {
    const s = (o: object) => ({ key: 'k', key2: null, scope: 'user' as const, model: 'gemini-2.5-flash', requests: 2, ok: 2, failed: 0, in: 1e6, out: 0, thought: 0, ...o });
    const r = fold([s({}), s({ scope: 'system', key: 's' }), s({ key: 'u', model: 'set-me' })], 'feature', prices);
    expect(r.totals_by_scope.system.cost_usd).toBeCloseTo(0.3);
    expect(r.totals_by_scope.user.cost_usd).toBeCloseTo(0.3); // the unpriced row is excluded, not 0
    expect(r.totals_by_scope.user.unpriced_requests).toBe(2);
    expect(r.rows.find((x) => x.key === 'u')!.cost_usd).toBeNull();
  });

  describe('settings validation', () => {
    const ok = { model_prices: { m: { in_per_m: 1, out_per_m: 2, thinking_per_m: null, cached_in_per_m: null, note: 'x' } }, fx: { usd_inr: 90 },
      fixed_costs: [{ name: 'VPN', monthly_amount: 5, currency: 'USD', category: 'jd_pulling' }] };
    it('accepts a subset and fills ids', () => {
      const v = settings.validateSettings(ok);
      expect(v.model_prices!.m).toMatchObject({ in_per_m: 1, out_per_m: 2, currency: 'USD' });
      expect(v.fixed_costs![0].id).toMatch(/^fc_/);
      expect(settings.validateSettings({ fx: { usd_inr: 83.5 } })).toEqual({ fx: { usd_inr: 83.5 } });
    });
    it('rejects negatives, non-finite, unknown keys, bad enums, too many entries, long ids', () => {
      const bad = (b: unknown) => expect(() => settings.validateSettings(b)).toThrow(settings.SettingsError);
      bad({ model_prices: { m: { in_per_m: -1, out_per_m: 1 } } });
      bad({ model_prices: { m: { in_per_m: Infinity, out_per_m: 1 } } });
      bad({ model_prices: { m: { in_per_m: '1', out_per_m: 1 } } });
      bad({ model_prices: { m: { in_per_m: 1, out_per_m: 1, currency: 'INR' } } });
      bad({ model_prices: { ['x'.repeat(101)]: {} } });
      bad({ model_prices: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`m${i}`, {}])) });
      bad({ fixed_costs: [{ name: 'a', monthly_amount: 1, currency: 'EUR', category: 'other' }] });
      bad({ fixed_costs: [{ name: 'a', monthly_amount: 1, currency: 'USD', category: 'rent' }] });
      bad({ fixed_costs: [{ name: 'a', monthly_amount: NaN, currency: 'USD', category: 'other' }] });
      bad({ fixed_costs: Array.from({ length: 201 }, () => ({ name: 'a', monthly_amount: 1, currency: 'USD', category: 'other' })) });
      bad({ fx: { usd_inr: 0 } });
      bad({ nope: 1 });
      bad([]);
    });
    it('merge: defaults until saved, models seen without a price show as unpriced', () => {
      const m = settings.mergeSettings({}, ['brand-new']);
      expect(m.fx.usd_inr).toBe(settings.DEFAULT_FX);
      expect(m.fixed_costs).toEqual([]);
      expect(m.model_prices['brand-new']).toMatchObject({ in_per_m: null, out_per_m: null });
      expect(m.model_prices['gemini-2.5-flash'].in_per_m).toBe(0.3);
    });
  });

  describe('cost summary', () => {
    const now = new Date('2026-11-15T12:00:00Z');
    const sl = (o: object) => ({ day: '2026-11-15', cls: 'user_ops' as const, feature: 'ai_tailor', model: 'gemini-2.5-flash', requests: 4, ok: 4, in: 4e6, out: 1e6, thought: 0, ok_in: 4e6, ok_out: 1e6, ok_thought: 0, ...o });
    const s = settings.mergeSettings({ fx: { usd_inr: 80 }, fixed_costs: [
      { id: 'a', name: 'Pi', monthly_amount: 30, currency: 'USD', category: 'compute', note: null },
      { id: 'b', name: 'VPN', monthly_amount: 800, currency: 'INR', category: 'jd_pulling', note: null },
    ] });
    it('prorates monthly x days / 30 and converts INR', () => {
      expect(summary.prorate(30, 7)).toBeCloseTo(7);
      expect(summary.toUsd(800, 'INR', 80)).toBe(10);
      expect(summary.fixedMonthly(s.fixed_costs, 80)).toEqual({ compute: 30, jd_pulling: 10, other: 0 });
    });
    it('totals, per-user, daily, per-operation and unpriced', () => {
      const slices = [sl({}), sl({ cls: 'enrichment', feature: 'enrich_company', model: 'gemma-4-31b-it' }), sl({ cls: 'other_system', feature: 'background_match', day: '2026-11-14' }),
        sl({ model: 'mystery', requests: 3, ok: 0, ok_in: 0, ok_out: 0 })];
      const r = summary.summarize(slices, slices, { total: 10, paying: 1, active_period: 4, active_month: 4, active_by_day: { '2026-11-15': 2 } }, s, 30, now);
      const one = (4 * 0.3 + 1 * 2.5); // 4M in x 0.3 + 1M out x 2.5 = 3.7
      expect(one).toBeCloseTo(3.7);
      expect(r.totals.ai_user_ops).toBeCloseTo(3.7);
      expect(r.totals.ai_enrichment).toBe(0); // free model
      expect(r.totals.ai_other_system).toBeCloseTo(3.7);
      expect(r.totals.compute_fixed).toBeCloseTo(30);
      expect(r.totals.jd_pulling_fixed).toBeCloseTo(10);
      expect(r.totals.total).toBeCloseTo(3.7 + 3.7 + 30 + 10);
      expect(r.per_user.total_per_active_user).toBeCloseTo(r.totals.total / 4);
      expect(r.per_user.total_per_registered_user).toBeCloseTo(r.totals.total / 10);
      expect(r.daily).toHaveLength(30);
      expect(r.daily[29]).toMatchObject({ day: '2026-11-15', active_users: 2, ai_user_ops: 3.7 });
      expect(r.daily[28].ai_other_system).toBeCloseTo(3.7);
      expect(r.daily[0].compute).toBeCloseTo(1); // 30 / 30 per day
      expect(r.unpriced).toEqual([{ model: 'mystery', requests: 3 }]);
      expect(r.by_model.find((m) => m.model === 'mystery')!.cost).toBeNull();
      expect(r.by_operation.find((o) => o.feature === 'ai_tailor' && o.model === 'gemini-2.5-flash')).toMatchObject({ count: 4, avg_tokens_in: 1e6, avg_cost: 0.925 });
      expect(r.by_feature.find((f) => f.feature === 'background_match')!.feature_label).toBe('Job ranking (background)');
      expect(r.inr.total).toBeCloseTo(r.totals.total * 80);
    });
    it('month projection extrapolates AI and adds the full fixed month; no active users is null, not a divide by zero', () => {
      const m = summary.monthly(15, 40, 5, now); // Nov 15 12:00 = 14.5 days of 30
      expect(m.projected_month_end).toBeCloseTo((15 / 14.5) * 30 + 40, 4);
      expect(m.month_to_date).toBeCloseTo(15 + (40 * 14.5) / 30, 4);
      expect(summary.monthly(0, 0, 0, now).per_active_user_projected).toBeNull();
      const empty = summary.summarize([], [], { total: 0, paying: 0, active_period: 0, active_month: 0, active_by_day: {} }, s, 7, now);
      expect(empty.per_user.total_per_active_user).toBeNull();
      expect(empty.daily).toHaveLength(7);
    });
  });
});
