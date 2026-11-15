import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { Input, Select } from '../components/ui/field';
import { adminCostSettings, adminCostSummary, adminSaveCostSettings, type CostSettings, type CostSummary, type FixedCategory } from './api';
import { Chip, Err, Stat, Table, Td, errText, num, useLoad } from './AdminKit';
import { AiUsage, PerOperation, PerUser } from './AdminAiCost';
import { DAY_PARTS, buildPayload, dayStack, inr, isUnpriced, money, toDraft, usd, type DayPart, type SettingsDraft } from './costLogic';

const SUBS = [['overview', 'Overview'], ['usage', 'AI usage'], ['operation', 'Per operation'], ['user', 'Per user'], ['settings', 'Settings']] as const;
type Sub = (typeof SUBS)[number][0];
const SEG: Record<DayPart, { fill: string; swatch: string }> = {
  ai_user_ops: { fill: 'fill-primary', swatch: 'bg-primary' },
  ai_enrichment: { fill: 'fill-primary/50', swatch: 'bg-primary/50' },
  compute: { fill: 'fill-foreground/60', swatch: 'bg-foreground/60' },
  jd_pulling: { fill: 'fill-foreground/30', swatch: 'bg-foreground/30' },
  other: { fill: 'fill-border-strong', swatch: 'bg-border-strong' },
};

/** Costs: what the product costs to run, in USD and INR. Everything is an ESTIMATE from prices and fixed costs the owner enters on the Settings sub-tab. */
export function AdminCosts() {
  const [sub, setSub] = useState<Sub>('overview');
  const [days, setDays] = useState(30);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Costs section">
          {SUBS.map(([id, label]) => <Chip key={id} on={sub === id} onClick={() => setSub(id)}>{label}</Chip>)}
        </div>
        {sub !== 'settings' && (
          <>
            <label className="ml-auto text-muted-foreground" htmlFor="cost-days">Last</label>
            <Select id="cost-days" className="w-32" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option>
            </Select>
          </>
        )}
      </div>
      {sub === 'overview' && <Overview days={days} />}
      {sub === 'usage' && <AiUsage days={days} />}
      {sub === 'operation' && <PerOperation days={days} />}
      {sub === 'user' && <PerUser days={days} />}
      {sub === 'settings' && <Settings />}
    </div>
  );
}

const Estimate = ({ children }: { children: React.ReactNode }) => (
  <p className="rounded-md border border-border bg-muted p-3 text-xs text-muted-foreground" role="note"><b className="text-foreground">ESTIMATE.</b> {children}</p>
);

function Overview({ days }: { days: number }) {
  const sum = useLoad(() => adminCostSummary(days), [days]);
  const set = useLoad(adminCostSettings);
  const s = sum.data;
  const fx = s?.fx?.usd_inr ?? s?.usd_inr ?? set.data?.fx.usd_inr ?? 0;
  return (
    <div className="space-y-8">
      <Estimate>
        AI cost is tokens times the per-model prices you set (thinking billed as output unless a thinking price is set). Fixed costs (compute, JD pulling, other) are the monthly amounts
        prorated to the period (monthly x days / 30). A model with no price is left out and listed below, never counted as $0.
        {fx > 0 ? ` INR uses your rate of ${fx} per USD.` : ' Set a USD to INR rate in Settings to see INR.'}
      </Estimate>
      <Err>{sum.error || set.error}</Err>
      {s && s.unpriced.length > 0 && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          No price set for {s.unpriced.map((u) => `${u.model} (${num(u.requests)} requests)`).join(', ')}. Their AI cost is excluded from every figure here. Set them in Settings.
        </p>
      )}
      {s && <Cards s={s} fx={fx} />}
      {s && s.daily.length > 0 && <DailyStack daily={s.daily} fx={fx} />}
      {s && <Breakdowns s={s} fx={fx} />}
    </div>
  );
}

function Cards({ s, fx }: { s: CostSummary; fx: number }) {
  const t = s.totals;
  const aiTotal = t.ai_user_ops == null && t.ai_enrichment == null && t.ai_other_system == null ? null : (t.ai_user_ops ?? 0) + (t.ai_enrichment ?? 0) + (t.ai_other_system ?? 0);
  const today = s.daily.at(-1);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Last {s.period.days} days</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Estimated total" value={usd(t.total)} sub={`${inr(t.total, fx)} · ${num(s.users.active_period)} active of ${num(s.users.total)} users`} />
        <Stat label="Per active user" value={usd(s.per_user.total_per_active_user)} sub={`${inr(s.per_user.total_per_active_user, fx)} · AI ${usd(s.per_user.ai_per_active_user)} · compute ${usd(s.per_user.compute_per_active_user)}`} />
        <Stat label="Per registered user" value={usd(s.per_user.total_per_registered_user)} sub={`${inr(s.per_user.total_per_registered_user, fx)} · ${num(s.users.paying)} paying`} />
        <Stat label="Latest day" value={usd(today?.total)} sub={today ? `${today.day} · ${inr(today.total, fx)} · ${num(today.active_users)} active` : 'no data'} />
        <Stat label="Month to date" value={usd(s.monthly.month_to_date)} sub={inr(s.monthly.month_to_date, fx)} />
        <Stat label="Projected month end" value={usd(s.monthly.projected_month_end)} sub={`${inr(s.monthly.projected_month_end, fx)} · ${usd(s.monthly.per_active_user_projected)} per active user`} />
        <Stat label="AI (all)" value={usd(aiTotal)} sub={`${inr(aiTotal, fx)} · user ${usd(t.ai_user_ops)} · JD ${usd(t.ai_enrichment)} · other ${usd(t.ai_other_system)}`} />
        <Stat label="Compute + JD pulling + other" value={usd(t.compute_fixed + t.jd_pulling_fixed + t.other_fixed)} sub={`compute ${usd(t.compute_fixed)} · JD pulling ${usd(t.jd_pulling_fixed)} · other ${usd(t.other_fixed)}`} />
      </div>
      <Table head={['Bucket', 'What it is', 'USD', 'INR']}>
        {([
          ['User operations (AI)', 'AI requests made on behalf of a signed-in person: tailor, evaluate, answers', t.ai_user_ops],
          ['JD pulling (AI)', 'Enrichment and job-fact extraction while pulling job descriptions', t.ai_enrichment],
          ['Other system AI', 'Ranking (background), embeddings and other jobs with no user', t.ai_other_system],
          ['Compute (fixed)', 'Pi, laptop, hosting: monthly amounts prorated', t.compute_fixed],
          ['JD pulling (fixed)', 'VPN and similar fixed costs of fetching jobs', t.jd_pulling_fixed],
          ['Other (fixed)', 'Domain, Cloudflare and the rest', t.other_fixed],
        ] as const).map(([name, what, v]) => (
          <tr key={name}><Td className="font-medium">{name}</Td><Td className="text-xs text-muted-foreground">{what}</Td><Td className="tabular-nums">{usd(v)}</Td><Td className="tabular-nums">{inr(v, fx)}</Td></tr>
        ))}
        <tr className="bg-muted/50 font-semibold"><Td>Total</Td><Td>{''}</Td><Td className="tabular-nums">{usd(t.total)}</Td><Td className="tabular-nums">{inr(t.total, fx)}</Td></tr>
      </Table>
    </section>
  );
}

/** One stacked bar per day (inline SVG): user AI, JD AI, compute, JD pulling and any other AI. The tooltip carries the numbers. */
function DailyStack({ daily, fx }: { daily: CostSummary['daily']; fx: number }) {
  const stacks = daily.map((d) => ({ d, st: dayStack(d) }));
  const totalOf = (st: Record<DayPart, number>) => DAY_PARTS.reduce((a, [k]) => a + st[k], 0);
  const max = Math.max(1e-9, ...stacks.map((x) => totalOf(x.st)));
  const w = 600 / Math.max(1, daily.length);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Daily cost</h2>
      <figure className="rounded-md border border-border bg-card p-4">
        <svg viewBox="0 0 600 100" preserveAspectRatio="none" className="h-32 w-full" role="img" aria-label={`Estimated cost per day, stacked, peak ${usd(max)}`}>
          {stacks.map(({ d, st }, i) => {
            let y = 98;
            return (
              <g key={d.day}>
                <title>{`${d.day}: ${money(d.total, fx)} · ${num(d.active_users)} active · ${usd(d.cost_per_active_user)} per active user`}</title>
                {DAY_PARTS.map(([k]) => {
                  const h = (st[k] / max) * 92;
                  y -= h;
                  return h > 0 ? <rect key={k} x={i * w + 1} y={y} width={Math.max(1, w - 2)} height={h} className={SEG[k].fill} /> : null;
                })}
              </g>
            );
          })}
        </svg>
        <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {DAY_PARTS.map(([k, label]) => <span key={k} className="inline-flex items-center gap-1.5"><span className={`size-2.5 rounded-xs ${SEG[k].swatch}`} />{label}</span>)}
          <span>Estimated USD per day, peak {usd(max)}.</span>
        </figcaption>
      </figure>
      <Table head={['Day', 'User AI', 'JD AI', 'Compute', 'JD pulling', 'Total', 'Total INR', 'Active users', 'Per active user']}>
        {[...daily].reverse().map((d) => (
          <tr key={d.day} className="hover:bg-muted/50">
            <Td>{d.day}</Td><Td className="tabular-nums">{usd(d.ai_user_ops)}</Td><Td className="tabular-nums">{usd(d.ai_enrichment)}</Td>
            <Td className="tabular-nums">{usd(d.compute)}</Td><Td className="tabular-nums">{usd(d.jd_pulling)}</Td>
            <Td className="tabular-nums font-semibold">{usd(d.total)}</Td><Td className="tabular-nums">{inr(d.total, fx)}</Td>
            <Td className="tabular-nums">{num(d.active_users)}</Td><Td className="tabular-nums">{usd(d.cost_per_active_user)}</Td>
          </tr>
        ))}
      </Table>
    </section>
  );
}

function Breakdowns({ s, fx }: { s: CostSummary; fx: number }) {
  return (
    <>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Cost of one operation</h2>
        <p className="text-xs text-muted-foreground">Average estimated cost and tokens of a single tailor, evaluate, draft and so on, per feature and model.</p>
        <Table head={['Feature', 'Model', 'Count', 'Avg tokens in', 'Avg tokens out', 'Avg thinking', 'Est. cost / op', 'INR / op']}>
          {s.by_operation.map((o, i) => (
            <tr key={`${o.feature}-${o.model}-${i}`} className="hover:bg-muted/50">
              <Td>{o.feature_label ?? o.feature}</Td><Td>{o.model ?? '-'}</Td><Td className="tabular-nums">{num(o.count)}</Td>
              <Td className="tabular-nums">{num(Math.round(o.avg_tokens_in))}</Td><Td className="tabular-nums">{num(Math.round(o.avg_tokens_out))}</Td><Td className="tabular-nums">{num(Math.round(o.avg_tokens_thought))}</Td>
              <Td className="tabular-nums font-semibold">{usd(o.avg_cost)}</Td><Td className="tabular-nums">{inr(o.avg_cost, fx)}</Td>
            </tr>
          ))}
        </Table>
        {s.by_operation.length === 0 && <p className="text-sm text-muted-foreground">No AI requests in this range.</p>}
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">By model</h2>
        <Table head={['Model', 'Requests', 'Tokens in', 'Tokens out', 'Thinking', 'Est. cost', 'INR']}>
          {s.by_model.map((m) => (
            <tr key={m.model} className="hover:bg-muted/50">
              <Td>{m.model}</Td><Td className="tabular-nums">{num(m.requests)}</Td><Td className="tabular-nums">{num(m.in)}</Td><Td className="tabular-nums">{num(m.out)}</Td><Td className="tabular-nums">{num(m.thought)}</Td>
              <Td className="tabular-nums font-semibold">{usd(m.cost)}</Td><Td className="tabular-nums">{inr(m.cost, fx)}</Td>
            </tr>
          ))}
        </Table>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">By feature</h2>
        <Table head={['Feature', 'Requests', 'Est. cost', 'INR']}>
          {s.by_feature.map((f) => (
            <tr key={f.feature} className="hover:bg-muted/50">
              <Td>{f.feature_label ?? f.feature}</Td><Td className="tabular-nums">{num(f.requests)}</Td><Td className="tabular-nums font-semibold">{usd(f.cost)}</Td><Td className="tabular-nums">{inr(f.cost, fx)}</Td>
            </tr>
          ))}
        </Table>
      </section>
    </>
  );
}

const CATEGORIES: { id: FixedCategory; label: string }[] = [{ id: 'compute', label: 'Compute' }, { id: 'jd_pulling', label: 'JD pulling' }, { id: 'other', label: 'Other' }];
const newId = () => `fc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Editable model prices (USD per 1M tokens), fixed monthly costs and the USD to INR rate. Save sends all three in one PUT. */
function Settings() {
  const { data, error, reload } = useLoad(adminCostSettings);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Load once, and again after a save; an auto-refresh tick must never overwrite what the owner is typing.
  useEffect(() => { if (data && !dirty) setDraft(toDraft(data)); }, [data, dirty]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const edit = (f: (d: SettingsDraft) => SettingsDraft) => { setDraft((d) => (d ? f(d) : d)); setDirty(true); setToast(null); };
  const save = async () => {
    if (!draft) return;
    const b = buildPayload(draft);
    if (!b.ok) { setProblem(b.error); return; }
    setProblem(null); setSaving(true);
    try {
      const saved: CostSettings = await adminSaveCostSettings(b.payload);
      setDraft(toDraft({ ...saved, models_seen: saved.models_seen ?? data?.models_seen ?? [] }));
      setDirty(false);
      setToast('Saved. Cost figures now use these prices.');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setToast(null), 4000);
      void reload();
    } catch (e) { setProblem(errText(e)); } finally { setSaving(false); }
  };

  if (!draft) return <><Err>{error}</Err>{!error && <p className="text-sm text-muted-foreground" role="status">Loading…</p>}</>;
  const unpriced = draft.prices.filter(isUnpriced);
  const fxN = Number(draft.fx);
  return (
    <div className="space-y-8">
      <Estimate>These numbers drive every estimate in the Costs tab. Prices are USD per 1,000,000 tokens (check the provider's pricing page); leave a price empty if you do not know it and that model is flagged instead of counted as $0. Thinking empty means billed at the output price.</Estimate>
      {unpriced.length > 0 && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          Set a price for {unpriced.map((p) => p.model).join(', ')}. Until then their cost is excluded.
        </p>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Model prices (USD per 1M tokens)</h2>
        <Table head={['Model', 'Requests 30d', 'Input', 'Output', 'Thinking', 'Cached input', 'Note']}>
          {draft.prices.map((p, i) => {
            const set = (k: 'inM' | 'outM' | 'thinkM' | 'cachedM' | 'note') => (e: React.ChangeEvent<HTMLInputElement>) => edit((d) => ({ ...d, prices: d.prices.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)) }));
            const num_ = (k: 'inM' | 'outM' | 'thinkM' | 'cachedM', label: string) => (
              <Td><Input aria-label={`${p.model} ${label} price per million tokens`} inputMode="decimal" className="w-24" value={p[k]} onChange={set(k)} placeholder={k === 'thinkM' ? 'as output' : 'set price'} /></Td>
            );
            return (
              <tr key={p.model} className={isUnpriced(p) ? 'bg-destructive/5' : ''}>
                <Td className="font-mono text-xs">{p.model}{isUnpriced(p) && <span className="ml-2 text-destructive">set price</span>}</Td>
                <Td className="tabular-nums">{num(p.seen)}</Td>
                {num_('inM', 'input')}{num_('outM', 'output')}{num_('thinkM', 'thinking')}{num_('cachedM', 'cached input')}
                <Td><Input aria-label={`${p.model} note`} className="w-64" value={p.note} onChange={set('note')} placeholder="source and date" /></Td>
              </tr>
            );
          })}
        </Table>
        {draft.prices.length === 0 && <p className="text-sm text-muted-foreground">No models seen yet.</p>}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Fixed monthly costs</h2>
        <p className="text-xs text-muted-foreground">Pi power and hardware, the laptop, a VPN, Cloudflare, the domain. Prorated by days / 30 in the summary. Category decides which bucket it lands in.</p>
        <Table head={['Name', 'Monthly amount', 'Currency', 'Category', 'Note', '']}>
          {draft.fixed.map((f, i) => {
            const patch = (p: Partial<typeof f>) => edit((d) => ({ ...d, fixed: d.fixed.map((x, j) => (j === i ? { ...x, ...p } : x)) }));
            return (
              <tr key={f.id}>
                <Td><Input aria-label="Cost name" className="w-48" value={f.name} onChange={(e) => patch({ name: e.target.value })} /></Td>
                <Td><Input aria-label={`${f.name || 'Cost'} monthly amount`} inputMode="decimal" className="w-28" value={f.amount} onChange={(e) => patch({ amount: e.target.value })} /></Td>
                <Td><Select aria-label={`${f.name || 'Cost'} currency`} className="w-24" value={f.currency} onChange={(e) => patch({ currency: e.target.value as 'USD' | 'INR' })}><option value="USD">USD</option><option value="INR">INR</option></Select></Td>
                <Td><Select aria-label={`${f.name || 'Cost'} category`} className="w-32" value={f.category} onChange={(e) => patch({ category: e.target.value as FixedCategory })}>{CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</Select></Td>
                <Td><Input aria-label={`${f.name || 'Cost'} note`} className="w-56" value={f.note} onChange={(e) => patch({ note: e.target.value })} /></Td>
                <Td><Button size="sm" variant="danger" onClick={() => edit((d) => ({ ...d, fixed: d.fixed.filter((_, j) => j !== i) }))}>Remove</Button></Td>
              </tr>
            );
          })}
        </Table>
        <Button size="sm" onClick={() => edit((d) => ({ ...d, fixed: [...d.fixed, { id: newId(), name: '', amount: '0', currency: 'USD', category: 'compute', note: '' }] }))}>Add a cost</Button>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">USD to INR</h2>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">1 USD =
          <Input aria-label="INR per USD" inputMode="decimal" className="w-28" value={draft.fx} onChange={(e) => edit((d) => ({ ...d, fx: e.target.value }))} /> INR
          <span className="text-xs">Your estimate, not a live rate{fxN > 0 ? ` (₹${fxN} per $1)` : ''}.</span>
        </label>
      </section>

      <Err>{problem}</Err>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => void save()} loading={saving} disabled={!dirty}>Save settings</Button>
        {dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
        {toast && <span role="status" className="rounded-md border border-border bg-card px-3 py-1.5 text-sm shadow-sm">{toast}</span>}
      </div>
    </div>
  );
}
