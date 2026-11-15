import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Select } from '../components/ui/field';
import { adminAiCost, adminAiPerOperation, adminAiPerUser, type AiCostRow, type AiCostTotals } from './api';
import { Bars, Chip, Err, Pill, Stat, Table, Td, num, useLoad } from './AdminKit';
import { inScope, sumByKey, totalsFor, usd } from './costLogic';

type Scope = 'all' | 'user' | 'system';

/** AI cost: an ESTIMATE from a price table (contract section 4). System = our own embedding/enrichment jobs, user = work a person asked for. */
export function AdminAiCost() {
  const [days, setDays] = useState(30);
  const [scope, setScope] = useState<Scope>('all');
  const model = useLoad(() => adminAiCost('model', days), [days]);
  const feature = useLoad(() => adminAiCost('feature', days), [days]);
  const day = useLoad(() => adminAiCost('day', days), [days]);
  const perOp = useLoad(() => adminAiPerOperation(days), [days]);
  const perUser = useLoad(() => adminAiPerUser(days), [days]);
  const error = model.error || feature.error || day.error || perOp.error || perUser.error;

  const totals = model.data ? totalsFor(scope, model.data.totals, model.data.totals_by_scope, model.data.rows) : null;
  const dayTotals = day.data ? sumByKey(inScope(day.data.rows, scope)) : [];
  const peak = Math.max(0, ...dayTotals.map((d) => d.cost_usd ?? 0));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="text-muted-foreground" htmlFor="cost-days">Last</label>
        <Select id="cost-days" className="w-32" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option>
        </Select>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Scope">
          <Chip on={scope === 'all'} onClick={() => setScope('all')}>All</Chip>
          <Chip on={scope === 'user'} onClick={() => setScope('user')}>User requests</Chip>
          <Chip on={scope === 'system'} onClick={() => setScope('system')}>System (embed, enrichment)</Chip>
        </div>
      </div>
      <Err>{error}</Err>
      <p className="rounded-md border border-border bg-muted p-3 text-xs text-muted-foreground" role="note">
        <b className="text-foreground">ESTIMATE.</b> Cost is tokens times a per-model price table in the API (thinking billed as output), not a bill.
        A model with no price shows n/a, never $0, and is left out of sums. {model.data?.pricing_note}
      </p>

      {totals && <Totals t={totals} split={scope === 'all' ? model.data?.totals_by_scope : undefined} />}

      <Section title="By model" rows={model.data?.rows} scope={scope} />
      <Section title="By feature" rows={feature.data?.rows} scope={scope} label />

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">By day</h2>
        {dayTotals.length > 0 && (
          <Bars
            label={`Estimated cost per day, peak ${usd(peak)}`} caption={`Estimated USD per day (peak ${usd(peak)}).`}
            data={dayTotals.map((d) => ({ key: d.key, value: d.cost_usd, title: `${d.key}: ${usd(d.cost_usd)} · ${d.requests} requests` }))}
          />
        )}
        <Section title="" rows={day.data?.rows} scope={scope} />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">By user (last {days} days, top 50)</h2>
        <Table head={['User', 'Requests', 'Tokens in', 'Tokens out', 'Thinking', 'Total tokens', 'Est. cost']}>
          {(perUser.data ?? []).map((u) => (
            <tr key={u.user_id} className="hover:bg-muted/50">
              <Td><Link to={`/users/${u.user_id}`} className="font-mono text-xs underline underline-offset-4">{u.email || u.user_id.slice(0, 8)}</Link></Td>
              <Td className="tabular-nums">{num(u.requests)}</Td><Td className="tabular-nums">{num(u.in)}</Td><Td className="tabular-nums">{num(u.out)}</Td>
              <Td className="tabular-nums">{num(u.thought)}</Td><Td className="tabular-nums">{num(u.in + u.out + u.thought)}</Td><Td className="tabular-nums">{usd(u.cost_usd)}</Td>
            </tr>
          ))}
        </Table>
        {perUser.data?.length === 0 && <p className="text-sm text-muted-foreground">No user AI requests in this range.</p>}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Cost of one operation</h2>
        <p className="text-xs text-muted-foreground">Average tokens and estimated cost of a single tailor, evaluate, answer and so on, per feature and model; p95 is the heavy end.</p>
        <Table head={['Feature', 'Model', 'Count', 'Avg in', 'Avg out', 'Avg thinking', 'Avg total', 'p95 total tokens', 'Est. cost / op']}>
          {(perOp.data ?? []).map((o, i) => (
            <tr key={`${o.feature}-${o.model}-${i}`} className="hover:bg-muted/50">
              <Td>{o.feature_label ?? o.feature}</Td><Td>{o.model ?? '-'}</Td><Td className="tabular-nums">{num(o.count)}</Td>
              <Td className="tabular-nums">{num(Math.round(o.avg_in))}</Td><Td className="tabular-nums">{num(Math.round(o.avg_out))}</Td><Td className="tabular-nums">{num(Math.round(o.avg_thought))}</Td>
              <Td className="tabular-nums">{num(Math.round(o.avg_in + o.avg_out + o.avg_thought))}</Td><Td className="tabular-nums">{num(o.p95_total_tokens)}</Td>
              <Td className="tabular-nums font-semibold">{usd(o.avg_cost_usd)}</Td>
            </tr>
          ))}
        </Table>
        {perOp.data?.length === 0 && <p className="text-sm text-muted-foreground">No AI requests in this range.</p>}
      </section>
    </div>
  );
}

function Totals({ t, split }: { t: AiCostTotals; split?: Partial<Record<'system' | 'user', AiCostTotals>> }) {
  const sub = (x: AiCostTotals) => `${num(x.in)} in · ${num(x.out)} out · ${num(x.thought)} thinking`;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Totals</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Estimated cost" value={usd(t.cost_usd)} sub={`${num(t.requests)} requests · ${num(t.ok)} ok · ${num(t.failed)} failed`} />
        <Stat label="Total tokens" value={num(t.total)} sub={sub(t)} />
        {split?.user && <Stat label="User requests" value={usd(split.user.cost_usd)} sub={`${num(split.user.requests)} requests · ${num(split.user.total)} tokens`} />}
        {split?.system && <Stat label="System (embed, enrichment)" value={usd(split.system.cost_usd)} sub={`${num(split.system.requests)} requests · ${num(split.system.total)} tokens`} />}
      </div>
    </section>
  );
}

/** One grouped table: the key, its scope, then requests and tokens in/out/thinking/total (sums and averages) and the estimated cost. */
function Section({ title, rows, scope, label }: { title: string; rows?: AiCostRow[]; scope: Scope; label?: boolean }) {
  if (!rows) return null;
  const shown = inScope(rows, scope);
  return (
    <section className="space-y-3">
      {title && <h2 className="text-lg font-semibold">{title}</h2>}
      <Table head={['Key', 'Scope', 'Requests', 'OK', 'Failed', 'Tokens in', 'Tokens out', 'Thinking', 'Total tokens', 'Avg in', 'Avg out', 'Avg thinking', 'Est. cost', 'Est. cost / ok']}>
        {shown.map((r, i) => (
          <tr key={`${r.key}-${r.key2 ?? ''}-${r.scope ?? ''}-${i}`} className={`hover:bg-muted/50 ${r.scope === 'system' ? 'text-muted-foreground' : ''}`}>
            <Td>{label && r.feature_label ? r.feature_label : r.key}{r.key2 ? ` · ${r.key2}` : ''}</Td>
            <Td>{r.scope ? <Pill tone={r.scope === 'system' ? 'muted' : 'ok'}>{r.scope}</Pill> : '-'}</Td>
            {[r.requests, r.ok, r.failed, r.in, r.out, r.thought, r.total, Math.round(r.avg_in), Math.round(r.avg_out), Math.round(r.avg_thought)].map((v, j) => <Td key={j} className="tabular-nums">{num(v)}</Td>)}
            <Td className="tabular-nums font-semibold">{usd(r.cost_usd)}</Td><Td className="tabular-nums">{usd(r.avg_cost_usd_per_ok)}</Td>
          </tr>
        ))}
      </Table>
      {shown.length === 0 && <p className="text-sm text-muted-foreground">No AI requests in this range{scope === 'all' ? '' : ' for this scope'}.</p>}
    </section>
  );
}
