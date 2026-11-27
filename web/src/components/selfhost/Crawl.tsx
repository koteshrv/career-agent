import { useEffect, useRef, useState } from 'react';
import { mutate } from 'swr';
import { Play } from 'lucide-react';
import { Button } from '../ui/button';
import { Spinner } from '../ui/skeleton';
import { useToast } from '../ui/toast';
import { selfhost, type CrawlRun } from '../../lib/selfhost';
import { fmtNum, formatRelativeTime } from '../../lib/utils';
import { useCrawlRuns, useSelfhostStatus } from './useSelfhost';

const seconds = (run: CrawlRun) => {
  const end = run.finished_at ? Date.parse(run.finished_at) : Date.now();
  const s = Math.max(0, Math.round((end - Date.parse(run.started_at)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

/** Runs now / progress of a crawl: starts one, then polls status and the run list until it ends. `needBoards`: no board is picked, so there is nothing to run. */
export function CrawlControl({ needBoards = false, label = 'Run a crawl now' }: { needBoards?: boolean; label?: string }) {
  const toast = useToast();
  const { data: status, mutate: reloadStatus } = useSelfhostStatus();
  const running = status?.crawler.state === 'running';
  const { data: runs, mutate: reloadRuns } = useCrawlRuns(running);
  const [starting, setStarting] = useState(false);
  // The run list was last read while the crawl was still running: read it once more when it ends so the finished row shows.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) void mutate('selfhost:runs');
    wasRunning.current = running;
  }, [running]);
  const latest = runs?.[0];
  const live = running ? (latest && !latest.finished_at ? latest : undefined) : undefined;

  const start = async () => {
    setStarting(true);
    try {
      await selfhost().crawl();
      // The crawler picks the request up within a few seconds; show it as running at once.
      await Promise.all([reloadStatus(), reloadRuns(), mutate('selfhost:runs')]);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start the crawl.', 'error');
    } finally {
      setStarting(false);
    }
  };

  const errors = latest?.errors?.length ?? 0;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={start} loading={starting || running} disabled={needBoards}><Play aria-hidden />{running ? 'Crawling' : label}</Button>
        <p role="status" aria-live="polite" className="min-w-0 text-sm text-muted-foreground">
          {needBoards && !running ? 'Pick at least one board first.' : null}
          {running && (live ? <><span className="font-medium text-foreground tabular-nums">{fmtNum(live.jobs_seen)}</span> jobs seen · <span className="tabular-nums">{fmtNum(live.jobs_new)}</span> new · {live.boards} boards · {seconds(live)}</> : 'Starting. The crawler picks this up within a few seconds.')}
          {!running && !needBoards && latest && <>Last run {formatRelativeTime(latest.finished_at ?? latest.started_at)}: <span className="font-medium text-foreground tabular-nums">{fmtNum(latest.jobs_new)}</span> new jobs{errors ? `, ${errors} board${errors === 1 ? '' : 's'} had errors` : ''}.</>}
          {!running && !needBoards && !latest && 'Not run yet.'}
        </p>
      </div>
      {running && <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full w-1/3 animate-pulse rounded-full bg-foreground/60" /></div>}
      {status && !running && status.crawler.jobs_active > 0 && <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground tabular-nums">{fmtNum(status.crawler.jobs_active)}</span> open jobs in your index.</p>}
    </div>
  );
}

/** The last 20 crawl runs. */
export function RunsTable() {
  const { data: runs, error } = useCrawlRuns();
  if (error) return <p role="alert" className="text-sm text-destructive">Could not load the crawl runs.</p>;
  if (!runs) return <p className="text-sm text-muted-foreground flex items-center gap-2"><Spinner />Loading runs</p>;
  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No crawl has run yet.</p>;
  return (
    <div className="overflow-x-auto rounded-xs border border-border-strong bg-card">
      <table className="w-full min-w-[34rem] text-left text-sm">
        <thead className="border-b border-border text-xs text-muted-foreground">
          <tr>{['Started', 'Took', 'Boards', 'Jobs seen', 'New', 'Closed', 'Errors'].map((h, i) => <th key={h} scope="col" className={`px-3.5 py-2 font-medium ${i > 1 ? 'text-right' : ''}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-border tabular-nums">
          {runs.map((r) => (
            <tr key={r.id}>
              <td className="px-3.5 py-2 whitespace-nowrap">{formatRelativeTime(r.started_at)}</td>
              <td className="px-3.5 py-2 whitespace-nowrap text-muted-foreground">{r.finished_at ? seconds(r) : 'running'}</td>
              <td className="px-3.5 py-2 text-right">{r.boards}</td>
              <td className="px-3.5 py-2 text-right">{fmtNum(r.jobs_seen)}</td>
              <td className="px-3.5 py-2 text-right">{fmtNum(r.jobs_new)}</td>
              <td className="px-3.5 py-2 text-right">{fmtNum(r.jobs_expired)}</td>
              <td className="px-3.5 py-2 text-right" title={r.errors.map(String).join('\n') || undefined}>{r.errors.length || '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
