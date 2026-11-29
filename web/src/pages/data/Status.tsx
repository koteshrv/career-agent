import { useEffect, useState } from 'react';
import { Page, PageHeader } from '../../components/ui/page';
import { Skeleton } from '../../components/ui/skeleton';
import { fetchStatus } from '../../lib/statsApi';
import type { SiteStatus, StatusBar, StatusState } from '../../lib/stats';

const LABEL: Record<StatusState, string> = { operational: 'Operational', degraded: 'Degraded', outage: 'Outage' };
const HEADLINE: Record<StatusState, string> = { operational: 'All systems operational', degraded: 'Some systems are degraded', outage: 'Some systems are down' };
const COLOR: Record<StatusBar, string> = { operational: 'bg-emerald-500', degraded: 'bg-amber-500', outage: 'bg-red-500', none: 'bg-muted' };
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Public status: component states, a 24-hour bar each, and the owner's incident notes. */
export function Status() {
  const [s, setS] = useState<SiteStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setFailed(false);
    fetchStatus(ctl.signal).then(setS).catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => ctl.abort();
  }, [tries]);

  // The page itself loaded, so the website is up; the API does not probe it unless it is told the address.
  const components = s ? (s.components.some((c) => c.id === 'website') ? s.components : [{ id: 'website', name: 'Website', state: 'operational' as const, uptime_24h: null, bars: [] }, ...s.components]) : [];
  const open = s?.incidents.filter((i) => !i.resolved_at) ?? [];
  const past = s?.incidents.filter((i) => i.resolved_at) ?? [];

  return (
    <Page>
      <PageHeader title="Status" description="How CareerAgent is doing right now, and over the last 24 hours." />
      {failed && (
        <div role="alert" className="rounded-sm border border-border p-4 text-sm">
          <p className="font-medium">Degraded: the API did not answer.</p>
          <p className="mt-1 text-muted-foreground">Your browser could not reach it. <button type="button" onClick={() => setTries((n) => n + 1)} className="underline underline-offset-4">Check again</button></p>
        </div>
      )}
      {!failed && !s && <div role="status" aria-label="Loading" className="space-y-3"><Skeleton className="h-10 w-1/2" />{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-14" />)}</div>}
      {s && (
        <>
          <p className="flex items-center gap-3 text-2xl font-semibold">
            <span aria-hidden="true" className={`size-3 rounded-full ${COLOR[s.state]}`} />{HEADLINE[s.state]}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Updated {when(s.updated_at)}</p>

          {open.length > 0 && (
            <section aria-label="Current incidents" className="mt-6 space-y-3">
              {open.map((i) => (
                <div key={i.id} className="rounded-sm border border-border p-4 text-sm">
                  <p className="font-medium">{i.title} <span className="font-normal text-muted-foreground">· {i.severity} · since {when(i.started_at)}</span></p>
                  {i.body && <p className="mt-1 whitespace-pre-line text-muted-foreground">{i.body}</p>}
                </div>
              ))}
            </section>
          )}

          <ul className="mt-6">
            {components.map((c) => (
              <li key={c.id} className="border-b border-border py-4">
                <div className="flex items-center justify-between gap-4 text-sm">
                  <span className="font-medium">{c.name}</span>
                  <span className="flex items-center gap-2">
                    <span aria-hidden="true" className={`size-2 rounded-full ${COLOR[c.state]}`} />{LABEL[c.state]}
                  </span>
                </div>
                {c.bars.length > 0 && (
                  <>
                    <div className="mt-2 flex h-6 gap-[2px]" role="img" aria-label={`${c.name}, last 24 hours${c.uptime_24h !== null ? `: ${c.uptime_24h}% up` : ''}`}>
                      {c.bars.map((b, i) => <span key={i} className={`flex-1 rounded-[2px] ${COLOR[b]}`} title={`${24 - i}h ago: ${b === 'none' ? 'no data' : LABEL[b]}`} />)}
                    </div>
                    <p className="mt-1 flex justify-between text-xs text-muted-foreground"><span>24 hours ago</span><span>{c.uptime_24h !== null ? `${c.uptime_24h}% uptime` : 'Now'}</span></p>
                  </>
                )}
              </li>
            ))}
          </ul>

          <p className="mt-6 text-sm text-muted-foreground">
            CareerAgent is run by a small team, and like any online service we can't promise 100% uptime. Short interruptions for maintenance and upgrades are expected. When something is down, it shows here.
          </p>

          <h2 className="mt-8 text-base font-semibold">Past incidents</h2>
          {past.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No incidents in the last 14 days.</p> : (
            <ul className="mt-2 space-y-4">
              {past.map((i) => (
                <li key={i.id} className="text-sm">
                  <p className="font-medium">{i.title} <span className="font-normal text-muted-foreground">· resolved {when(i.resolved_at!)}</span></p>
                  {i.body && <p className="mt-1 whitespace-pre-line text-muted-foreground">{i.body}</p>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Page>
  );
}
