import { useEffect, useState } from 'react';
import { Page, PageHeader } from '../../components/ui/page';
import { Skeleton } from '../../components/ui/skeleton';
import { fetchStatus } from '../../lib/statsApi';
import type { SiteStatus } from '../../lib/stats';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'Not reported');
const Row = ({ k, v, ok }: { k: string; v: string; ok?: boolean }) => (
  <div className="flex items-center justify-between gap-4 border-b border-border py-3 text-sm">
    <dt className="text-muted-foreground">{k}</dt>
    <dd className="flex items-center gap-2">{ok !== undefined && <span aria-hidden="true" className={`size-2 rounded-full ${ok ? 'bg-emerald-500' : 'bg-amber-500'}`} />}{v}</dd>
  </div>
);

/** Site status: what the API reports about itself right now. There is no history, because none is recorded. */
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

  const apiOk = !!s && s.api === 'ok';
  const ok = apiOk && !!s?.database?.up;
  return (
    <Page>
      <PageHeader title="Status" description="How CareerAgent is doing right now." />
      {failed && <div role="alert" className="rounded-sm border border-border p-4 text-sm"><p className="font-medium">Degraded: the API did not answer.</p><p className="mt-1 text-muted-foreground">Your browser could not reach it. <button type="button" onClick={() => setTries((n) => n + 1)} className="underline underline-offset-4">Check again</button></p></div>}
      {!failed && !s && <div role="status" aria-label="Loading" className="space-y-3"><Skeleton className="h-10 w-1/2" />{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8" />)}</div>}
      {s && (
        <>
          <p className="flex items-center gap-3 text-2xl font-semibold"><span aria-hidden="true" className={`size-3 rounded-full ${ok ? 'bg-emerald-500' : 'bg-amber-500'}`} />{ok ? 'All systems operational' : 'Degraded'}</p>
          <dl className="mt-6">
            <Row k="API" v={apiOk ? 'Up' : s.api || 'Unknown'} ok={apiOk} />
            <Row k="Database" v={s.database?.up ? 'Up' : 'Down'} ok={!!s.database?.up} />
            <Row k="Last job pull" v={when(s.last_pull_at)} />
            <Row k="Index updated" v={when(s.snapshot_updated_at)} />
          </dl>
        </>
      )}
    </Page>
  );
}
