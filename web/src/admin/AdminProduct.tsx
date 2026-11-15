import { useState } from 'react';
import { Link } from 'react-router-dom';
import { adminProductMetrics } from './api';
import { Err, Pill, Stat, Table, Td, num, useLoad } from './AdminKit';
import { Button } from '../components/ui/button';
import { PageSkeleton } from '../components/ui/skeleton';
import { ExtensionPanel } from './AdminPanels';

export function AdminProduct() {
  const { data, error, busy, reload } = useLoad(adminProductMetrics);
  const [chartView, setChartView] = useState<'dau' | 'new_users'>('dau');

  if (error && !data) {
    return (
      <div className="space-y-4">
        <Err>{error}</Err>
        <Button size="sm" onClick={reload} loading={busy}>
          Retry
        </Button>
      </div>
    );
  }

  if (!data) return <PageSkeleton label="Loading product metrics" />;

  const dau = data.dau ?? 0;
  const wau = data.wau ?? 0;
  const mau = data.mau ?? 0;
  const stickiness = mau > 0 ? `${((dau / mau) * 100).toFixed(1)}%` : '-';

  // Chart data
  const series = chartView === 'new_users' && data.new_users_series_30d?.length
    ? data.new_users_series_30d
    : data.dau_series_30d ?? [];
  const maxSeries = Math.max(1, ...series.map((x) => x.users ?? 0));

  // Funnel steps
  const f = data.funnel_7d ?? { signups: 0, profile_done: 0, first_search: 0, first_apply: 0, first_ai: 0 };
  const baseSignups = Math.max(1, f.signups ?? 1);
  const funnelSteps = [
    { label: '1. Signups', count: f.signups ?? 0, pct: 100 },
    { label: '2. Profile completed', count: f.profile_done ?? 0, pct: Math.round(((f.profile_done ?? 0) / baseSignups) * 100) },
    { label: '3. First search', count: f.first_search ?? 0, pct: Math.round(((f.first_search ?? 0) / baseSignups) * 100) },
    { label: '4. First apply', count: f.first_apply ?? 0, pct: Math.round(((f.first_apply ?? 0) / baseSignups) * 100) },
    { label: '5. First AI call', count: f.first_ai ?? 0, pct: Math.round(((f.first_ai ?? 0) / baseSignups) * 100) },
  ];

  // AI metrics
  const ai = data.ai ?? { requests: 0, failed: 0, failure_rate: 0, out_of_credits: 0 };
  const failureRatePct = typeof ai.failure_rate === 'number'
    ? ai.failure_rate <= 1
      ? `${(ai.failure_rate * 100).toFixed(1)}%`
      : `${ai.failure_rate.toFixed(1)}%`
    : '0%';

  const formatRetentionPct = (v: number | null | undefined) => {
    if (v == null) return '-';
    const pct = v <= 1 ? Math.round(v * 100) : Math.round(v);
    return `${pct}%`;
  };

  return (
    <div className="space-y-8">
      {/* Top Active Users Grid */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Product metrics</h2>
          <Button size="sm" onClick={reload} loading={busy}>
            Refresh
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="DAU" value={num(dau)} sub="daily active users" />
          <Stat label="WAU" value={num(wau)} sub="weekly active users" />
          <Stat label="MAU" value={num(mau)} sub="monthly active users" />
          <Stat label="Stickiness (DAU/MAU)" value={stickiness} sub="active engagement ratio" />
        </div>
      </section>

      {/* 30-Day Series Chart */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">30-day activity trend</h3>
          {data.new_users_series_30d && data.new_users_series_30d.length > 0 && (
            <div className="flex rounded-xs bg-muted p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setChartView('dau')}
                className={`rounded-xs px-2 py-0.5 font-medium transition-colors ${
                  chartView === 'dau' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'
                }`}
              >
                Active users
              </button>
              <button
                type="button"
                onClick={() => setChartView('new_users')}
                className={`rounded-xs px-2 py-0.5 font-medium transition-colors ${
                  chartView === 'new_users' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'
                }`}
              >
                New users
              </button>
            </div>
          )}
        </div>
        {series.length === 0 ? (
          <p className="text-sm text-muted-foreground">No series data available.</p>
        ) : (
          <figure className="rounded-md border border-border bg-card p-4">
            <svg
              viewBox="0 0 600 80"
              preserveAspectRatio="none"
              className="h-24 w-full"
              role="img"
              aria-label={`${chartView === 'dau' ? 'DAU' : 'New users'} for 30 days, peak ${maxSeries}`}
            >
              {series.map((x, i) => {
                const h = ((x.users ?? 0) / maxSeries) * 72;
                return (
                  <rect
                    key={x.day}
                    x={i * 20 + 2}
                    y={78 - h}
                    width="16"
                    height={Math.max(h, 2)}
                    className="fill-primary/70 transition-all hover:fill-primary"
                  >
                    <title>{`${x.day}: ${x.users} ${chartView === 'dau' ? 'active users' : 'new users'}`}</title>
                  </rect>
                );
              })}
            </svg>
            <figcaption className="mt-2 text-xs text-muted-foreground">
              {chartView === 'dau' ? 'Active users' : 'New users'} per day, last 30 days (peak {maxSeries}).
            </figcaption>
          </figure>
        )}
      </section>

      {/* 7-Day Funnel */}
      <section className="space-y-3">
        <h3 className="text-base font-semibold">Activation funnel (last 7 days)</h3>
        <div className="space-y-2 rounded-md border border-border bg-card p-4">
          {funnelSteps.map((step) => (
            <div key={step.label} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="font-medium text-foreground">{step.label}</span>
                <span className="tabular-nums text-muted-foreground">
                  {num(step.count)} ({step.pct}%)
                </span>
              </div>
              <div className="h-3 w-full overflow-hidden rounded-xs bg-muted">
                <div
                  className="h-full bg-primary/70 transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(step.pct, 0))}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* AI Performance & Failure Rate */}
      <section className="space-y-3">
        <h3 className="text-base font-semibold">AI reliability & credits</h3>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Total AI requests" value={num(ai.requests)} />
          <Stat
            label="Failed requests"
            value={num(ai.failed)}
            sub={ai.failed > 0 ? <span className="text-destructive font-medium">Attention needed</span> : 'All healthy'}
          />
          <Stat
            label="Failure rate"
            value={failureRatePct}
            sub={<Pill tone={ai.failed > 0 ? 'bad' : 'ok'}>{ai.failed > 0 ? 'Has failures' : 'Zero errors'}</Pill>}
          />
          <Stat
            label="Out of credits events"
            value={num(ai.out_of_credits)}
            sub="upgrade / paywall touchpoints"
          />
        </div>
      </section>

      <ExtensionPanel />

      {/* Retention Cohorts Table */}
      <section className="space-y-3">
        <h3 className="text-base font-semibold">Retention cohorts</h3>
        {(!data.retention || data.retention.length === 0) ? (
          <p className="text-sm text-muted-foreground">No retention cohort data recorded yet.</p>
        ) : (
          <Table head={['Cohort date', 'Cohort size', 'Day 1', 'Day 7', 'Day 30']}>
            {data.retention.map((r) => (
              <tr key={r.cohort_day} className="hover:bg-muted/50">
                <Td className="font-mono text-xs">{r.cohort_day}</Td>
                <Td className="tabular-nums">{num(r.size)}</Td>
                <Td className="tabular-nums">{formatRetentionPct(r.d1)}</Td>
                <Td className="tabular-nums">{formatRetentionPct(r.d7)}</Td>
                <Td className="tabular-nums">{formatRetentionPct(r.d30)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </section>

      {/* Top Users Table */}
      <section className="space-y-3">
        <h3 className="text-base font-semibold">Top active users (last 7 days)</h3>
        {(!data.top_users_7d || data.top_users_7d.length === 0) ? (
          <p className="text-sm text-muted-foreground">No active user data in the last 7 days.</p>
        ) : (
          <Table head={['User', 'AI Requests', 'Searches', 'Applies', 'Total events']}>
            {data.top_users_7d.map((u) => (
              <tr key={u.user_id} className="hover:bg-muted/50">
                <Td>
                  <Link to={`/users/${u.user_id}`} className="underline underline-offset-4 text-xs font-mono">
                    {u.email || u.user_id.slice(0, 8)}
                  </Link>
                </Td>
                <Td className="tabular-nums">{num(u.ai_requests)}</Td>
                <Td className="tabular-nums">{num(u.searches)}</Td>
                <Td className="tabular-nums">{num(u.applies)}</Td>
                <Td className="tabular-nums font-semibold">{num(u.events)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </section>
    </div>
  );
}
