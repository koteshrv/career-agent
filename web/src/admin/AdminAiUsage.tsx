import { useState } from 'react';
import { Select } from '../components/ui/field';
import { adminAiUsage, type AiUsageBy } from './api';
import { Err, Table, Td, num, useLoad } from './AdminKit';

const ms = (n: number | null) => (n == null ? '-' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);

/** AI tokens, credits, cost and latency per user / model / feature / day. Metadata only. */
export function AdminAiUsage() {
  const [group, setGroup] = useState<AiUsageBy>('user');
  const [days, setDays] = useState(7);
  const { data, error, busy } = useLoad(() => adminAiUsage(group, days), [group, days]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="text-muted-foreground" htmlFor="ai-by">By</label>
        <Select id="ai-by" className="w-32" value={group} onChange={(e) => setGroup(e.target.value as AiUsageBy)}>
          <option value="user">User</option><option value="model">Model</option><option value="feature">Feature</option><option value="day">Day</option>
        </Select>
        <label className="text-muted-foreground" htmlFor="ai-days">Last</label>
        <Select id="ai-days" className="w-28" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>7 days</option><option value={30}>30 days</option>
        </Select>
        {busy && <span className="text-muted-foreground" role="status">Loading…</span>}
      </div>
      <Err>{error}</Err>
      {data && data.open_breakers.length > 0 && (
        <p className="text-sm">Circuit breaker open: {data.open_breakers.map((b) => b.model).join(', ')} (skipped until it cools down).</p>
      )}
      <Table head={[group[0].toUpperCase() + group.slice(1), 'Requests', 'OK', 'Failed', 'Tokens in', 'Tokens out', 'Thought', 'Credits', 'Cost USD', 'p50', 'p95', 'Fallback']}>
        {(data?.groups ?? []).map((g) => (
          <tr key={g.group} className="hover:bg-muted/50">
            <Td>{group === 'feature' && g.feature_label ? g.feature_label : g.group}</Td>
            {[num(g.requests), num(g.ok), num(g.failed), num(g.tokens_in), num(g.tokens_out), num(g.thought_tokens), String(g.credits), g.cost_usd.toFixed(4), ms(g.p50_latency_ms), ms(g.p95_latency_ms), `${Math.round(g.fallback_rate * 100)}%`]
              .map((v, i) => <Td key={i} className="tabular-nums">{v}</Td>)}
          </tr>
        ))}
      </Table>
      {data && data.groups.length === 0 && <p className="text-sm text-muted-foreground">No AI requests in this range.</p>}
      <p className="text-xs text-muted-foreground">Latency, thought tokens and fallback only exist for requests since the details migration; older rows count in tokens and credits only. Fallback: share of requests that needed more than one model.</p>
    </div>
  );
}
