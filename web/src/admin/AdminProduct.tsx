import { useState } from 'react';
import { Link } from 'react-router-dom';
import { adminProductMetrics, adminVisitors } from './api';
import { Err, Pill, Stat, Table, Td, num, useLoad } from './AdminKit';
import { Button } from '../components/ui/button';
import { PageSkeleton } from '../components/ui/skeleton';
import { ExtensionPanel } from './AdminPanels';

type ChartView = 'dau' | 'unsigned' | 'new_users' | 'conversions';

export function AdminProduct() {
  const { data, error, busy, reload } = useLoad(adminProductMetrics);
  const [chartView, setChartView] = useState<ChartView>('dau');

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

  const uns = data.unsigned ?? { dau: 0, wau: 0, mau: 0, raw_dau: 0, raw_wau: 0, raw_mau: 0 };
  const totalActiveToday = dau + (uns.dau ?? 0);
  const conv = data.conversions;

  // Chart data
  const seriesMap: Record<ChartView, { label: string; unit: string; rows: { day: string; users: number }[] }> = {
    dau: { label: 'Signed-in DAU', unit: 'active users', rows: data.dau_series_30d ?? [] },
    unsigned: { label: 'Unsigned (engaged)', unit: 'engaged unsigned visitors', rows: data.unsigned_series_30d ?? [] },
    new_users: { label: 'New signups', unit: 'new users', rows: data.new_users_series_30d ?? [] },
    conversions: { label: 'Paid conversions', unit: 'new paid users', rows: data.conversions_series_30d ?? [] },
  };
  const activeChart = seriesMap[chartView];
  const series = activeChart.rows.length ? activeChart.rows : (data.dau_series_30d ?? []);
  const maxSeries = Math.max(1, ...series.map((x) => x.users ?? 0));
  const totalSeries = series.reduce((sum, x) => sum + (x.users ?? 0), 0);

  // 7-day Funnel steps
  const f = data.funnel_7d ?? { signups: 0, profile_done: 0, first_search: 0, first_apply: 0, first_ai: 0 };
  const baseSignups = Math.max(1, f.signups ?? 1);
  const funnelSteps = [
    { label: '1. Signups', count: f.signups ?? 0, pct: f.signups > 0 ? 100 : 0 },
    { label: '2. Profile / resume ready', count: f.profile_done ?? 0, pct: f.signups > 0 ? Math.round(((f.profile_done ?? 0) / baseSignups) * 100) : 0 },
    { label: '3. First search', count: f.first_search ?? 0, pct: f.signups > 0 ? Math.round(((f.first_search ?? 0) / baseSignups) * 100) : 0 },
    { label: '4. First apply', count: f.first_apply ?? 0, pct: f.signups > 0 ? Math.round(((f.first_apply ?? 0) / baseSignups) * 100) : 0 },
    { label: '5. First AI call', count: f.first_ai ?? 0, pct: f.signups > 0 ? Math.round(((f.first_ai ?? 0) / baseSignups) * 100) : 0 },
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
      {/* Top Active Users Grid: Signed-in + Engaged Unsigned */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Product &amp; Growth metrics</h2>
            <p className="text-xs text-muted-foreground">
              Signed-in accounts plus engaged unsigned visitors (bot-filtered: 2+ events or an action like search/job view).
            </p>
          </div>
          <Button size="sm" onClick={reload} loading={busy}>
            Refresh
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Signed-in DAU" value={num(dau)} sub="active accounts in 24h" />
          <Stat label="Signed-in WAU" value={num(wau)} sub="active accounts in 7d" />
          <Stat label="Signed-in MAU" value={num(mau)} sub="active accounts in 30d" />
          <Stat label="Stickiness (DAU/MAU)" value={stickiness} sub="signed-in engagement ratio" />
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat
            label="Unsigned DAU (engaged)"
            value={num(uns.dau)}
            sub={`${num(uns.raw_dau)} raw in 24h`}
          />
          <Stat
            label="Unsigned WAU (engaged)"
            value={num(uns.wau)}
            sub={`${num(uns.raw_wau)} raw in 7d`}
          />
          <Stat
            label="Unsigned MAU (engaged)"
            value={num(uns.mau)}
            sub={`${num(uns.raw_mau)} raw in 30d`}
          />
          <Stat
            label="Total active today"
            value={num(totalActiveToday)}
            sub={`${num(dau)} signed in + ${num(uns.dau)} unsigned`}
          />
        </div>
      </section>

      {/* Growth & Conversions Summary */}
      {conv && (
        <section className="space-y-4">
          <h3 className="text-base font-semibold">Growth &amp; conversions</h3>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat
              label="New signups"
              value={`+${num(conv.signups_24h)}`}
              sub={`+${num(conv.signups_7d)} in 7d · +${num(conv.signups_30d)} in 30d · ${num(conv.total_users)} total`}
            />
            <Stat
              label="Visitor → Signup (30d)"
              value={conv.visitor_to_signup_30d_pct != null ? `${conv.visitor_to_signup_30d_pct}%` : '-'}
              sub={`${conv.visitor_to_signup_7d_pct != null ? `${conv.visitor_to_signup_7d_pct}% in 7d · ` : ''}${num(conv.engaged_visitors_30d)} engaged visitors`}
            />
            <Stat
              label="Ever paid / Paying now"
              value={`${num(conv.ever_paid)} (${conv.signup_to_paid_pct}%)`}
              sub={`${num(conv.paying_now)} active · ₹${num(conv.mrr_inr)}/mo MRR`}
            />
            <Stat
              label="30d Paid &amp; Invites"
              value={num(conv.paid_30d)}
              sub={`${num(conv.referral_redemptions_30d)} invites redeemed (${num(conv.referral_redemptions_7d)} in 7d) · ${num(conv.active_passes)} passes`}
            />
          </div>

          {/* 30-day Full Visitor -> Paid Conversion Funnel */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="space-y-2 rounded-md border border-border bg-card p-4 lg:col-span-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                30-day conversion funnel (engaged visitors → paid)
              </h4>
              {(() => {
                const f30 = conv.funnel_30d;
                const steps = [
                  { label: 'Engaged visitors', count: f30.visitors },
                  { label: 'Signups', count: f30.signups },
                  { label: 'Profile / resume ready', count: f30.profile_done },
                  { label: 'First search', count: f30.first_search },
                  { label: 'First apply', count: f30.first_apply },
                  { label: 'First AI call', count: f30.first_ai },
                  { label: 'Paid customer', count: f30.paid },
                ];
                const topCount = Math.max(1, steps[0].count || f30.signups || 1);
                return steps.map((step, i) => {
                  const pctTop = topCount > 0 ? Math.round((step.count / topCount) * 1000) / 10 : 0;
                  const prevCount = i > 0 ? steps[i - 1].count : 0;
                  const stepRate = i > 0 && prevCount > 0 ? `${Math.round((step.count / prevCount) * 100)}% of prev` : null;
                  return (
                    <div key={step.label} className="space-y-1">
                      <div className="flex justify-between gap-2 text-xs">
                        <span className="font-medium text-foreground">{i + 1}. {step.label}</span>
                        <span className="tabular-nums text-muted-foreground">
                          {num(step.count)} ({pctTop}%{stepRate ? ` · ${stepRate}` : ''})
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-xs bg-muted">
                        <div
                          className="h-full bg-primary/70 transition-all duration-300"
                          style={{ width: `${Math.min(100, Math.max(pctTop, step.count > 0 ? 1 : 0))}%` }}
                        />
                      </div>
                    </div>
                  );
                });
              })()}
            </div>

            <div className="space-y-2 rounded-md border border-border bg-card p-4">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Sign-in methods (30d signups)
              </h4>
              {conv.signups_by_method_30d.length === 0 ? (
                <p className="text-xs text-muted-foreground">No signups in last 30 days.</p>
              ) : (
                <Table head={['Method', 'Signups', 'Paid']}>
                  {conv.signups_by_method_30d.map((m) => (
                    <tr key={m.method} className="hover:bg-muted/50">
                      <Td className="text-xs font-medium capitalize">{m.method}</Td>
                      <Td className="tabular-nums">{num(m.users)}</Td>
                      <Td className="tabular-nums">{num(m.paid)}</Td>
                    </tr>
                  ))}
                </Table>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 30-Day Series Chart */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">30-day growth trend</h3>
          <div className="flex flex-wrap rounded-xs bg-muted p-0.5 text-xs" role="group" aria-label="Chart metric">
            {([
              ['dau', 'Signed-in DAU'],
              ...(data.unsigned_series_30d?.length ? [['unsigned', 'Unsigned (engaged)'] as const] : []),
              ...(data.new_users_series_30d?.length ? [['new_users', 'New signups'] as const] : []),
              ...(data.conversions_series_30d?.length ? [['conversions', 'Paid'] as const] : []),
            ] as [ChartView, string][]).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setChartView(key)}
                className={`rounded-xs px-2.5 py-1 font-medium transition-colors ${
                  chartView === key ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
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
              aria-label={`${activeChart.label} for 30 days, peak ${maxSeries}`}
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
                    <title>{`${x.day}: ${x.users} ${activeChart.unit}`}</title>
                  </rect>
                );
              })}
            </svg>
            <figcaption className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
              <span>{activeChart.label} per day, last 30 days (peak {num(maxSeries)}, total {num(totalSeries)}).</span>
              {series.length > 0 && <span>{series[0].day} → {series[series.length - 1].day}</span>}
            </figcaption>
          </figure>
        )}
      </section>

      {/* Visitors Section */}
      <VisitorsSection />

      {/* 7-Day Funnel */}
      <section className="space-y-3">
        <h3 className="text-base font-semibold">Signed-in activation funnel (last 7 days)</h3>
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
        <h3 className="text-base font-semibold">AI reliability &amp; credits (7d)</h3>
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
  visit: 'Visit (all)',
  engaged: 'Engaged (2+ events or action)',
  search: 'Search',
  job_view: 'Job view',
  apply_click: 'Apply click',
  upgrade_view: 'Upgrade view',
  signup: 'Signup',
  paid: 'Paid customer',
};

function VisitorsSection() {
  const [days, setDays] = useState<number>(7);
  const { data, error, busy, reload } = useLoad(() => adminVisitors(days), [days]);

  return (
    <section className="space-y-4" aria-label="Visitors & Attribution">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">Visitors &amp; acquisition attribution</h3>
          <p className="text-xs text-muted-foreground">
            Engaged filters single-hit crawlers; channels combine UTM/referrer tags with redeemed invite links.
          </p>
        </div>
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
            <Stat
              label="Today (engaged)"
              value={num(data.engaged_visitors?.today ?? data.visitors?.today ?? 0)}
              sub={data.engaged_visitors ? `${num(data.visitors?.today ?? 0)} raw unique` : 'unique visitors'}
            />
            <Stat
              label="7 days (engaged)"
              value={num(data.engaged_visitors?.d7 ?? data.visitors?.d7 ?? 0)}
              sub={data.engaged_visitors ? `${num(data.visitors?.d7 ?? 0)} raw unique` : 'unique visitors'}
            />
            <Stat
              label="30 days (engaged)"
              value={num(data.engaged_visitors?.d30 ?? data.visitors?.d30 ?? 0)}
              sub={data.engaged_visitors ? `${num(data.visitors?.d30 ?? 0)} raw unique` : 'unique visitors'}
            />
          </div>

          {(data.visitors?.today ?? 0) === 0 &&
          (data.visitors?.d7 ?? 0) === 0 &&
          (data.visitors?.d30 ?? 0) === 0 &&
          (!data.funnel || data.funnel.length === 0 || data.funnel.every((f) => (f.visitors ?? 0) === 0)) &&
          (!data.by_country || data.by_country.length === 0) &&
          (!data.by_effective_source || data.by_effective_source.length === 0) ? (
            <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
              No visitor data yet. It starts counting from the day this shipped.
            </div>
          ) : (
            <>
              {data.funnel && data.funnel.length > 0 && (
                <div className="space-y-2 rounded-md border border-border bg-card p-4">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Visitor funnel ({days}d)
                  </h4>
                  {(() => {
                    const stepMap = new Map<string, number>(data.funnel.map((s) => [s.step, s.visitors]));
                    const ordered: { step: string; visitors: number }[] = [
                      { step: 'visit', visitors: stepMap.get('visit') ?? 0 },
                      ...(data.conversion_funnel ? [{ step: 'engaged', visitors: data.conversion_funnel.engaged }] : []),
                      { step: 'search', visitors: stepMap.get('search') ?? 0 },
                      { step: 'job_view', visitors: stepMap.get('job_view') ?? 0 },
                      ...(data.conversion_funnel ? [{ step: 'apply_click', visitors: data.conversion_funnel.apply_click }] : []),
                      { step: 'upgrade_view', visitors: stepMap.get('upgrade_view') ?? 0 },
                      { step: 'signup', visitors: stepMap.get('signup') ?? 0 },
                      ...(data.conversion_funnel ? [{ step: 'paid', visitors: data.conversion_funnel.paid }] : []),
                    ];
                    const baseCount = (data.conversion_funnel?.engaged || ordered[0]?.visitors) || 0;
                    return ordered.map((step, idx) => {
                      const pct = baseCount > 0 ? Math.round((step.visitors / baseCount) * 1000) / 10 : 0;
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
                              style={{ width: `${Math.min(100, Math.max(pct, step.visitors > 0 ? 1 : 0))}%` }}
                            />
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}

              {/* Acquisition Channels (Effective + Raw + Landing + Auth Method) */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {data.by_effective_source && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Effective signup channels ({days}d, incl. invite links)
                    </h4>
                    <p className="text-xs text-muted-foreground">
                      Enriches direct/unknown signups with redeemed invite link notes so campaign traffic is never lost.
                    </p>
                    {data.by_effective_source.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No signups in this window.</p>
                    ) : (
                      <Table head={['Channel', 'Signups', 'Activated', 'Paid']}>
                        {data.by_effective_source.map((r, i) => (
                          <tr key={i} className="hover:bg-muted/50">
                            <Td className="text-xs font-medium">
                              {r.channel}
                              {r.invite_note && !r.channel.includes(r.invite_note) && (
                                <span className="ml-1 text-muted-foreground">({r.invite_note})</span>
                              )}
                            </Td>
                            <Td className="tabular-nums">{num(r.signups)}</Td>
                            <Td className="tabular-nums">{num(r.activated)}</Td>
                            <Td className="tabular-nums">{num(r.paid)}</Td>
                          </tr>
                        ))}
                      </Table>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    First-touch source (utm_source / referrer)
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Visitors: first visits. Signed up: browser first touch (unknown = pre-existing browser or DNT).
                  </p>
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
              </div>

              {(data.by_landing?.length || data.by_method?.length) ? (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {data.by_landing && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Top signup landing paths ({days}d)
                      </h4>
                      <Table head={['Landing path', 'Signups', 'Paid']}>
                        {data.by_landing.map((l, i) => (
                          <tr key={i} className="hover:bg-muted/50">
                            <Td className="font-mono text-xs">{l.landing}</Td>
                            <Td className="tabular-nums">{num(l.signups)}</Td>
                            <Td className="tabular-nums">{num(l.paid)}</Td>
                          </tr>
                        ))}
                      </Table>
                    </div>
                  )}

                  {data.by_method && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Signup auth method ({days}d)
                      </h4>
                      <Table head={['Method', 'Signups', 'Paid']}>
                        {data.by_method.map((m, i) => (
                          <tr key={i} className="hover:bg-muted/50">
                            <Td className="text-xs font-medium capitalize">{m.method}</Td>
                            <Td className="tabular-nums">{num(m.signups)}</Td>
                            <Td className="tabular-nums">{num(m.paid)}</Td>
                          </tr>
                        ))}
                      </Table>
                    </div>
                  )}
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    By country
                  </h4>
                  {(!data.by_country || data.by_country.length === 0) ? (
                    <p className="text-xs text-muted-foreground">No country data yet.</p>
                  ) : (
                    <Table head={['Country', 'Engaged', 'Raw', 'Events']}>
                      {data.by_country.map((c, i) => (
                        <tr key={i} className="hover:bg-muted/50">
                          <Td className="font-mono text-xs">{c.country?.toUpperCase() || '-'}</Td>
                          <Td className="tabular-nums font-medium">{num(c.engaged ?? c.visitors)}</Td>
                          <Td className="tabular-nums text-muted-foreground">{num(c.visitors)}</Td>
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
