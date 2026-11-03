import { MarketTabs } from '../../components/MarketTabs';
import { useEffect, useState } from 'react';
import { Page, PageHeader } from '../../components/ui/page';
import { Skeleton } from '../../components/ui/skeleton';
import { Bars } from '../../components/Bars';
import { fetchOverview } from '../../lib/statsApi';
import { nf, type Overview } from '../../lib/stats';

/** Jobs added per day as one inline SVG of bars. */
function Daily({ days }: { days: Overview['added_last_30d'] }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const w = 300, h = 80, bw = w / days.length;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Jobs added per day, last ${days.length} days: ${days.map((d) => `${d.date} ${d.count}`).join(', ')}`} className="h-24 w-full">
      {days.map((d, i) => {
        const bh = Math.max(1, (d.count / max) * (h - 4));
        return <rect key={d.date} x={i * bw + 1} y={h - bh} width={Math.max(1, bw - 2)} height={bh} rx="1" className="fill-primary/60"><title>{`${d.date}: ${d.count}`}</title></rect>;
      })}
    </svg>
  );
}

const Stat = ({ n, text }: { n: number; text: string }) => (
  <div><p className="text-4xl font-semibold tabular-nums tracking-tight">{nf.format(n)}</p><p className="text-sm text-muted-foreground">{text}</p></div>
);

/** Open data: what the index holds, with no sign-in. */
export function Open() {
  const [d, setD] = useState<Overview | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setFailed(false);
    fetchOverview(ctl.signal).then(setD).catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => ctl.abort();
  }, [tries]);

  const share = (rows: Overview['by_work_mode']) => {
    const sum = rows.reduce((a, r) => a + r.count, 0) || 1;
    return rows.map((r) => ({ ...r, pct: Math.round((r.count / sum) * 100) }));
  };
  const days = d?.added_last_30d ?? [];

  return (
    <Page width="wide">
      <MarketTabs />
      <PageHeader title="Open data" description="What the CareerAgent index holds right now. No sign-in, nothing personal." />
      {failed && <div role="alert" className="rounded-sm border border-border p-4 text-sm">The numbers could not be loaded right now. <button type="button" onClick={() => setTries((n) => n + 1)} className="underline underline-offset-4">Try again</button></div>}
      {!failed && !d && <div role="status" aria-label="Loading" className="space-y-6"><Skeleton className="h-12 w-2/3" />{[0, 1, 2].map((i) => <Skeleton key={i} className="h-32" />)}</div>}
      {d && (
        <>
          <div className="flex flex-wrap gap-x-12 gap-y-4"><Stat n={d.jobs} text="open jobs" /><Stat n={d.companies} text="companies" /><Stat n={d.sources} text="career sites and boards" /></div>
          <div className="mt-10 grid gap-8 md:grid-cols-3">
            {([['Top cities', d.by_city], ['Top skills', d.by_skill], ['Top categories', d.by_category]] as const).map(([t, rows]) => (
              <section key={t}><h2 className="mb-2 text-sm font-medium text-muted-foreground">{t}</h2>
                {rows.length ? <Bars rows={rows.slice(0, 10)} pretty={t === 'Top categories'} /> : <p className="text-sm text-muted-foreground">No data yet.</p>}</section>
            ))}
          </div>
          <div className="mt-10 grid gap-8 md:grid-cols-2">
            <section><h2 className="mb-2 text-sm font-medium text-muted-foreground">Work mode</h2>
              {d.by_work_mode.length ? <><div className="flex h-3 overflow-hidden rounded-full bg-muted" aria-hidden="true">{share(d.by_work_mode).map((r, i) => <span key={r.key} style={{ width: `${r.pct}%` }} className={['bg-primary', 'bg-primary/60', 'bg-primary/30', 'bg-primary/15'][i % 4]} />)}</div>
                <ul className="mt-3 space-y-1 text-sm">{share(d.by_work_mode).map((r) => <li key={r.key} className="flex justify-between"><span>{r.key.replace(/^./, (c) => c.toUpperCase()).replace(/_/g, ' ')}</span><span className="tabular-nums text-muted-foreground">{r.pct}% · {nf.format(r.count)}</span></li>)}</ul></>
                : <p className="text-sm text-muted-foreground">No data yet.</p>}</section>
            <section><h2 className="mb-2 text-sm font-medium text-muted-foreground">Jobs added per day</h2>
              {days.length ? <><Daily days={days} /><p className="mt-1 text-xs text-muted-foreground">Last {days.length} days, {nf.format(days.reduce((a, x) => a + x.count, 0))} added.</p></> : <p className="text-sm text-muted-foreground">No data yet.</p>}</section>
          </div>
          <p className="mt-10 text-xs text-muted-foreground">How we count: one open posting on an employer’s own career site is one job; the same role reposted or listed twice is counted once.{d.updated_at && <> Updated {new Date(d.updated_at).toLocaleString()}.</>}</p>
        </>
      )}
    </Page>
  );
}
