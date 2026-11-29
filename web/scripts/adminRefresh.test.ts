import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { actorOf, dayRange, prependNew } from '../src/admin/activityLogic.ts';
import { inScope, sumByKey, totalsFor, usd } from '../src/admin/costLogic.ts';
import { hms, readRefresh, saveRefresh } from '../src/admin/refresh.ts';
import { markExtensionSeen, resetExtensionSeenForTest, trackExtensionApplications } from '../src/lib/extensionBridge.ts';
import { getEventQueueForTest, resetTrackingStateForTest } from '../src/lib/track.ts';

beforeEach(() => { resetTrackingStateForTest(); resetExtensionSeenForTest(); });

test('actorOf labels system, visitor and user (older APIs without actor too)', () => {
  assert.equal(actorOf({ actor: 'system', user_id: null }), 'system');
  assert.equal(actorOf({ user_id: 'u1' }), 'user');
  assert.equal(actorOf({ user_id: null }), 'visitor');
});

test('dayRange: since is start of the day, until is the start of the next day', () => {
  const r = dayRange('2026-11-10', '2026-11-12');
  assert.equal(r.since, new Date('2026-11-10T00:00:00').toISOString());
  assert.equal(r.until, new Date('2026-11-13T00:00:00').toISOString());
  assert.deepEqual(dayRange('', ''), {});
});

test('prependNew adds only unseen rows on top and keeps the loaded ones', () => {
  const row = (at: string, summary: string) => ({ at, user_id: 'u', email: null, type: 'search', summary, status: null });
  const cur = [row('2', 'b'), row('1', 'a')];
  const out = prependNew(cur, [row('3', 'c'), row('2', 'b')]);
  assert.deepEqual(out.map((r) => r.summary), ['c', 'b', 'a']);
  assert.equal(prependNew(cur, [row('2', 'b')]), cur);
});

test('refresh setting: default 30, remembered, junk and blocked storage fall back', () => {
  assert.equal(readRefresh(), 30); // no localStorage in node: try/catch path
  const store: Record<string, string> = {};
  (globalThis as Record<string, unknown>).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } };
  saveRefresh(10);
  assert.equal(readRefresh(), 10);
  saveRefresh(0);
  assert.equal(readRefresh(), 0);
  store.admin_refresh_s = '7';
  assert.equal(readRefresh(), 30);
  delete (globalThis as Record<string, unknown>).localStorage;
  assert.match(hms(new Date(2026, 10, 15, 9, 5, 3)), /09:05:03/);
  assert.equal(hms(null), '-');
});

const r = (key: string, scope: 'user' | 'system' | undefined, requests: number, cost: number | null) =>
  ({ key, scope, requests, ok: requests, failed: 0, in: 10, out: 5, thought: 1, total: 16, avg_in: 1, avg_out: 1, avg_thought: 0, cost_usd: cost, avg_cost_usd_per_ok: null });

test('AI cost: unknown cost is n/a never $0; sums skip unknowns; scope split', () => {
  assert.equal(usd(null), 'n/a');
  assert.equal(usd(0.00123), '$0.0012');
  assert.equal(usd(12.345), '$12.35');
  const rows = [r('2026-11-01', 'user', 2, 0.5), r('2026-11-01', 'system', 3, null), r('2026-11-02', 'system', 1, null)];
  assert.deepEqual(sumByKey(rows), [{ key: '2026-11-01', requests: 5, cost_usd: 0.5 }, { key: '2026-11-02', requests: 1, cost_usd: null }]);
  assert.equal(inScope(rows, 'system').length, 2);
  const all = { requests: 6, ok: 6, failed: 0, in: 60, out: 30, thought: 6, total: 96, cost_usd: 0.5 };
  assert.equal(totalsFor('user', all, undefined, rows).requests, 2);
  assert.equal(totalsFor('system', all, undefined, rows).cost_usd, null);
  assert.equal(totalsFor('system', all, { system: { ...all, requests: 9 } }, rows).requests, 9);
});

test('extension events: seen once per session with version; apply/autofill carry only the platform', async () => {
  markExtensionSeen('1.4.2');
  markExtensionSeen('1.4.2');
  trackExtensionApplications([{ status: 'APPLIED', atsProvider: 'greenhouse' }, { status: 'SAVED', atsProvider: undefined }]);
  const q = getEventQueueForTest();
  assert.deepEqual(q.map((e) => e.name), ['extension_seen', 'extension_apply', 'extension_autofill']);
  assert.deepEqual(q[0].props, { version: '1.4.2' });
  assert.deepEqual(q[1].props, { ats: 'greenhouse' });
});

// ---- Costs tab: editable settings and the summary helpers (API responses are mocked) ----
import { buildPayload, dayStack, inr, isUnpriced, money, toDraft } from '../src/admin/costLogic.ts';
import type { CostSettings } from '../src/admin/api.ts';

const settings: CostSettings = {
  model_prices: { 'gemini-3.8-flash': { in_per_m: 0.3, out_per_m: 2.5, thinking_per_m: null, cached_in_per_m: null, note: 'ai.google.dev 2026-11' } },
  fixed_costs: [{ id: 'f1', name: 'Server power', monthly_amount: 150, currency: 'INR', category: 'compute', note: null }],
  fx: { usd_inr: 88.5 },
  models_seen: [{ model: 'gemini-3.8-flash', requests_30d: 40 }, { model: 'brand-new-model', requests_30d: 3 }],
};

test('toDraft lists a seen model with no price as "set price"; buildPayload keeps it null, never 0', () => {
  const d = toDraft(settings);
  assert.deepEqual(d.prices.map((p) => p.model), ['brand-new-model', 'gemini-3.8-flash']);
  assert.equal(isUnpriced(d.prices[0]), true);
  assert.equal(isUnpriced(d.prices[1]), false);
  const b = buildPayload(d);
  assert.ok(b.ok);
  if (b.ok) {
    assert.equal(b.payload.model_prices!['brand-new-model'].in_per_m, null);
    assert.equal(b.payload.model_prices!['gemini-3.8-flash'].thinking_per_m, null); // empty = billed as output
    assert.equal(b.payload.model_prices!['gemini-3.8-flash'].out_per_m, 2.5);
    assert.deepEqual(b.payload.fx, { usd_inr: 88.5 });
    assert.equal(b.payload.fixed_costs![0].monthly_amount, 150);
  }
});

test('buildPayload rejects negative or non-numeric prices, a nameless cost and a bad rate', () => {
  const d = toDraft(settings);
  assert.equal(buildPayload({ ...d, prices: [{ ...d.prices[1], inM: '-1' }] }).ok, false);
  assert.equal(buildPayload({ ...d, prices: [{ ...d.prices[1], outM: 'abc' }] }).ok, false);
  assert.equal(buildPayload({ ...d, fixed: [{ ...d.fixed[0], name: ' ' }] }).ok, false);
  assert.equal(buildPayload({ ...d, fixed: [{ ...d.fixed[0], amount: '' }] }).ok, false);
  assert.equal(buildPayload({ ...d, fx: '0' }).ok, false);
});

test('inr / money: unknown stays n/a in both currencies; known shows USD and INR', () => {
  assert.equal(inr(null, 88), 'n/a');
  assert.equal(inr(1, 0), 'n/a');
  assert.equal(inr(0.5, 88), '₹44.00');
  assert.equal(money(null, 88), 'n/a');
  assert.equal(money(2, 90), '$2.00 · ₹180');
});

test('dayStack puts whatever total the API counted beyond the four parts in "other"', () => {
  const s = dayStack({ day: '2026-11-14', ai_user_ops: 1, ai_enrichment: 0.5, compute: 0.2, jd_pulling: 0.1, total: 2, active_users: 4, cost_per_active_user: 0.5 });
  assert.equal(s.other.toFixed(2), '0.20');
  assert.equal(dayStack({ day: 'x', ai_user_ops: null, ai_enrichment: null, compute: 1, jd_pulling: 0, total: null, active_users: 0, cost_per_active_user: null }).ai_user_ops, 0);
});
