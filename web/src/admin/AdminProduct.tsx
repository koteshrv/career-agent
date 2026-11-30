import { useState } from 'react';
import { Link } from 'react-router-dom';
import { adminProductMetrics, adminVisitors } from './api';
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

      {/* Visitors Section */}
      <VisitorsSection />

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


const VISITOR_STEP_NAMES: Record<string, string> = {
  visit: 'Visit',
  search: 'Search',
  job_view: 'Job view',
  upgrade_view: 'Upgrade view',
  signup: 'Signup',
};

function VisitorsSection() {
  const [days, setDays] = useState<number>(7);
  const { data, error, busy, reload } = useLoad(() => adminVisitors(days), [days]);

  return (
    <section className="space-y-3" aria-label="Visitors">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">Visitors (signed out and in)</h3>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xs bg-muted p-0.5 text-xs" role="group" aria-label="Filter by days">
            {([7, 30, 90] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`rounded-xs px-2.5 py-1 font-medium transition-colors ${
                  days === d ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {d} days
              </button>
            ))}
          </div>
          <Button size="sm" onClick={reload} loading={busy}>
            Refresh
          </Button>
        </div>
      </div>

      <Err>{error}</Err>

      {error && !data ? (
        <div className="rounded-md border border-border bg-card p-6 text-center">
          <p className="text-sm text-destructive mb-3">Failed to load visitor data.</p>
          <Button size="sm" onClick={reload} loading={busy}>
            Retry
          </Button>
        </div>
      ) : !data && busy ? (
        <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          Loading visitor metrics…
        </div>
      ) : data ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Stat label="Today" value={num(data.visitors?.today ?? 0)} sub="unique visitors" />
            <Stat label="7 days" value={num(data.visitors?.d7 ?? 0)} sub="unique visitors" />
            <Stat label="30 days" value={num(data.visitors?.d30 ?? 0)} sub="unique visitors" />
          </div>

          {(data.visitors?.today ?? 0) === 0 &&
          (data.visitors?.d7 ?? 0) === 0 &&
          (data.visitors?.d30 ?? 0) === 0 &&
          (!data.funnel || data.funnel.length === 0 || data.funnel.every((f) => (f.visitors ?? 0) === 0)) &&
          (!data.by_country || data.by_country.length === 0) ? (
            <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
              No visitor data yet. It starts counting from the day this shipped.
            </div>
          ) : (
            <>
              {data.funnel && data.funnel.length > 0 && (
                <div className="space-y-2 rounded-md border border-border bg-card p-4">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Visitor funnel
                  </h4>
                  {(() => {
                    const firstStepCount = data.funnel[0]?.visitors || 0;
                    return data.funnel.map((step, idx) => {
                      const pct = firstStepCount > 0 ? Math.round((step.visitors / firstStepCount) * 100) : 0;
                      const name = VISITOR_STEP_NAMES[step.step] || step.step.replace(/_/g, ' ');
                      return (
                        <div key={step.step} className="space-y-1">
                          <div className="flex justify-between text-xs">
                            <span className="font-medium text-foreground">{idx + 1}. {name}</span>
                            <span className="tabular-nums text-muted-foreground">
                              {num(step.visitors)} ({pct}%)
                            </span>
                          </div>
                          <div className="h-3 w-full overflow-hidden rounded-xs bg-muted">
                            <div
                              className="h-full bg-primary/70 transition-all duration-300"
                              style={{ width: `${Math.min(100, Math.max(pct, 0))}%` }}
                            />
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    By source (utm_source or referrer)
                  </h4>
                  <p className="text-xs text-muted-foreground">Visitors: first visits. Signed up: new accounts by their first touch; unknown = created before it was recorded, or Do Not Track.</p>
                  {(!data.by_source || data.by_source.length === 0) ? (
                    <p className="text-xs text-muted-foreground">No source data yet.</p>
                  ) : (
                    <Table head={['Source', 'Campaign', 'Visitors', 'Signed up']}>
                      {data.by_source.map((r, i) => (
                        <tr key={i} className="hover:bg-muted/50">
                          <Td className="text-xs font-medium">{r.source}{r.medium ? ` / ${r.medium}` : ''}</Td>
                          <Td className="text-xs text-muted-foreground">{r.campaign || '-'}</Td>
                          <Td className="tabular-nums">{num(r.visitors)}</Td>
                          <Td className="tabular-nums">{num(r.signups)}</Td>
                        </tr>
                      ))}
                    </Table>
                  )}
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    By country
                  </h4>
                  {(!data.by_country || data.by_country.length === 0) ? (
                    <p className="text-xs text-muted-foreground">No country data yet.</p>
                  ) : (
                    <Table head={['Country', 'Visitors', 'Events']}>
                      {data.by_country.map((c, i) => (
                        <tr key={i} className="hover:bg-muted/50">
                          <Td className="font-mono text-xs">{c.country?.toUpperCase() || '-'}</Td>
                          <Td className="tabular-nums">{num(c.visitors)}</Td>
                          <Td className="tabular-nums">{num(c.events)}</Td>
                        </tr>
                      ))}
                    </Table>
                  )}
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    By state / region
                  </h4>
                  {(!data.by_region || data.by_region.length === 0) ? (
                    <p className="text-xs text-muted-foreground">No region data yet.</p>
                  ) : (
                    <Table head={['Region, CC', 'Visitors']}>
                      {data.by_region.map((r, i) => {
                        const cc = r.country ? r.country.toUpperCase() : '';
                        const label = r.region && cc ? `${r.region}, ${cc}` : r.region || cc || '-';
                        return (
                          <tr key={i} className="hover:bg-muted/50">
                            <Td className="text-xs font-medium">{label}</Td>
                            <Td className="tabular-nums">{num(r.visitors)}</Td>
                          </tr>
                        );
                      })}
                    </Table>
                  )}
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    By city
                  </h4>
                  {(!data.by_city || data.by_city.length === 0) ? (
                    <p className="text-xs text-muted-foreground">No city data yet.</p>
                  ) : (
                    <Table head={['City', 'Location', 'Visitors']}>
                      {data.by_city.map((c, i) => {
                        const cc = c.country ? c.country.toUpperCase() : '';
                        const loc = c.region && cc ? `${c.region}, ${cc}` : c.region || cc || '-';
                        return (
                          <tr key={i} className="hover:bg-muted/50">
                            <Td className="text-xs font-medium">{c.city || '-'}</Td>
                            <Td className="text-xs text-muted-foreground">{loc}</Td>
                            <Td className="tabular-nums">{num(c.visitors)}</Td>
                          </tr>
                        );
                      })}
                    </Table>
                  )}
                </div>
              </div>
            </>
          )}
        </>
      ) : null}
    </section>
  );
}
