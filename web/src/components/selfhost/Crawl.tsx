import { Fragment, useEffect, useRef, useState } from 'react';
import { mutate } from 'swr';
import { ChevronDown, Play } from 'lucide-react';
import { Button } from '../ui/button';
import { Spinner } from '../ui/skeleton';
import { useToast } from '../ui/toast';
import { selfhost, type CrawlRun } from '../../lib/selfhost';
import { boardLine, boardsCell, boardsPercent, duration, phaseText, quietFor, runErrors, type CrawlProgress } from '../../lib/crawlProgress';
import { cn, fmtNum, formatRelativeTime } from '../../lib/utils';
import { EnrichProgressBlock } from './Enrichment';
import { enriching, useCrawlRuns, useNow, useSelfhostStatus } from './useSelfhost';

const took = (run: CrawlRun, now = Date.now()) => duration((run.finished_at ? Date.parse(run.finished_at) : now) - Date.parse(run.started_at));
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');

/** Board name + reason for each error of a run, collapsed behind a count. */
function ErrorList({ errors, open = false }: { errors: unknown[]; open?: boolean }) {
  const list = runErrors(errors);
  if (list.length === 0) return null;
  return (
    <details open={open} className="group text-sm">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        {list.length} {list.length === 1 ? 'error' : 'errors'}<ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <ul className="mt-1.5 space-y-1">
        {list.map((e, i) => <li key={i} className="break-words"><span className="font-medium text-foreground">{e.name}</span> <span className="text-muted-foreground">{e.reason}</span></li>)}
      </ul>
    </details>
  );
}

function Counter({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-base font-medium tabular-nums text-foreground">{fmtNum(value)}</dd>
    </div>
  );
}

/** The live block while a crawl runs: phase, boards bar, boards in flight, counters, elapsed time and recent events. */
export function CrawlProgressBlock({ progress, run, now }: { progress: CrawlProgress | null; run?: CrawlRun; now: number }) {
  const pct = boardsPercent(progress);
  const startedAt = progress?.started_at ?? run?.started_at ?? null;
  const quiet = quietFor(progress, now);
  const events = [...(progress?.events ?? [])].reverse();
  return (
    <div className="space-y-3 rounded-xs border border-border-strong bg-card p-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p role="status" aria-live="polite" className="text-sm font-medium text-foreground">{progress ? phaseText(progress.phase) : 'Starting. The crawler picks this up within a few seconds.'}</p>
        {startedAt && <p className="text-sm tabular-nums text-muted-foreground">{duration(now - Date.parse(startedAt))}</p>}
      </div>
      <div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Boards crawled"
          {...(pct === null ? {} : { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct })}>
          {pct === null
            ? <div className="h-full w-1/3 animate-pulse rounded-full bg-foreground/50" />
            : <div className="h-full rounded-full bg-foreground/70 transition-[width] duration-500" style={{ width: `${Math.max(pct, 2)}%` }} />}
        </div>
        {progress?.boards_total ? <p className="mt-1 text-xs tabular-nums text-muted-foreground">{fmtNum(progress.boards_done)} of {fmtNum(progress.boards_total)} boards</p> : null}
      </div>
      {progress && progress.current.length > 0 && (
        <ul className="space-y-0.5 text-sm" aria-label="Boards in progress">
          {progress.current.map((b, i) => (
            <li key={`${b.company}-${i}`} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-foreground">{b.company}</span>
              {b.provider && <span className="text-xs text-muted-foreground">{b.provider}</span>}
              <span className="tabular-nums text-muted-foreground">{boardLine(b, now, fmtNum)}</span>
            </li>
          ))}
        </ul>
      )}
      {progress && (
        <dl className="grid grid-cols-3 gap-3 border-t border-border pt-3">
          <Counter label="Jobs seen" value={progress.jobs_seen} />
          <Counter label="New" value={progress.jobs_new} />
          <Counter label="Errors" value={progress.errors} />
        </dl>
      )}
      {run && run.errors.length > 0 && <ErrorList errors={run.errors} />}
      {quiet > 20_000 && <p className="text-xs text-muted-foreground">No update for {duration(quiet)}. A large board can take a few minutes.</p>}
      {events.length > 0 && (
        <ol className="space-y-0.5 border-t border-border pt-2.5 text-xs text-muted-foreground" aria-label="Recent crawl events">
          {events.map((e, i) => <li key={`${e.at}-${i}`} className="flex gap-2"><span className="shrink-0 tabular-nums">{clock(e.at)}</span><span className="min-w-0 break-words">{e.text}</span></li>)}
        </ol>
      )}
    </div>
  );
}

/** What the last finished run did. */
export function RunSummary({ run }: { run: CrawlRun }) {
  return (
    <div className="space-y-1.5 text-sm">
      <p className="text-muted-foreground">
        Last run {formatRelativeTime(run.finished_at ?? run.started_at)}, took {took(run)}:{' '}
        <span className="tabular-nums">{boardsCell(run.boards, run.errors)} boards</span> ·{' '}
        <span className="tabular-nums">{fmtNum(run.jobs_seen)} seen</span> ·{' '}
        <span className="font-medium tabular-nums text-foreground">{fmtNum(run.jobs_new)} new</span> ·{' '}
        <span className="tabular-nums">{fmtNum(run.jobs_expired)} closed</span>
        {run.errors.length === 0 && ' · no errors'}
      </p>
      <ErrorList errors={run.errors} />
    </div>
  );
}

/** Runs now / progress of a crawl: starts one, then polls status (2 s) and the run list until it ends. `needBoards`: no board is picked, so there is nothing to run. */
export function CrawlControl({ needBoards = false, label = 'Run a crawl now' }: { needBoards?: boolean; label?: string }) {
  const toast = useToast();
  const { data: status, mutate: reloadStatus } = useSelfhostStatus();
  const running = status?.crawler.state === 'running';
  const { data: runs, mutate: reloadRuns } = useCrawlRuns(running);
  const [starting, setStarting] = useState(false);
  const now = useNow(running || enriching(status));
  // The run list was last read while the crawl was still running: read it once more when it ends so the finished row shows.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) void mutate('selfhost:runs');
    wasRunning.current = running;
  }, [running]);
  const latest = runs?.[0];
  const live = running && latest && !latest.finished_at ? latest : undefined;
  const lastDone = runs?.find((r) => r.finished_at);

  const start = async () => {
    setStarting(true);
    try {
      await selfhost().crawl();
      // The request shows as queued at once; the crawler picks it up within a few seconds.
      await Promise.all([reloadStatus(), reloadRuns(), mutate('selfhost:runs')]);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start the crawl.', 'error');
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={start} loading={starting || running} disabled={needBoards}><Play aria-hidden />{running ? 'Crawling' : label}</Button>
        {needBoards && !running && <p className="text-sm text-muted-foreground">Pick at least one board first.</p>}
        {!running && !needBoards && !lastDone && <p className="text-sm text-muted-foreground">Not run yet.</p>}
      </div>
      {running && <CrawlProgressBlock progress={status?.crawler.progress ?? null} run={live} now={now} />}
      {enriching(status) && status?.enrichment?.progress && (
        <EnrichProgressBlock progress={status.enrichment.progress} now={now}
          pending={status.enrichment.progress.phase === 'embedding' ? status.enrichment.embed_pending : status.enrichment.pending} />
      )}
      {!running && !needBoards && lastDone && <RunSummary run={lastDone} />}
      {status && !running && status.crawler.jobs_active > 0 && <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground tabular-nums">{fmtNum(status.crawler.jobs_active)}</span> open jobs in your index.</p>}
    </div>
  );
}

/** The last 20 crawl runs; a row opens to its timing and per-board errors. */
export function RunsTable() {
  const { data: runs, error } = useCrawlRuns();
  const [open, setOpen] = useState<string | null>(null);
  if (error) return <p role="alert" className="text-sm text-destructive">Could not load the crawl runs.</p>;
  if (!runs) return <p className="text-sm text-muted-foreground flex items-center gap-2"><Spinner />Loading runs</p>;
  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No crawl has run yet.</p>;
  const cols = ['Started', 'Took', 'Boards', 'Jobs seen', 'New', 'Closed', 'Errors'];
  return (
    <div className="overflow-x-auto rounded-xs border border-border-strong bg-card">
      <table className="w-full min-w-[34rem] text-left text-sm">
        <thead className="border-b border-border text-xs text-muted-foreground">
          <tr>{cols.map((h, i) => <th key={h} scope="col" className={`px-3.5 py-2 font-medium ${i > 1 ? 'text-right' : ''}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-border tabular-nums">
          {runs.map((r) => {
            const expanded = open === r.id;
            const errs = runErrors(r.errors);
            return (
              <Fragment key={r.id}>
                <tr className={cn(expanded && 'bg-muted/40')}>
                  <td className="px-3.5 py-2 whitespace-nowrap">
                    <button type="button" onClick={() => setOpen(expanded ? null : r.id)} aria-expanded={expanded} aria-controls={`run-${r.id}`}
                      className="inline-flex items-center gap-1 rounded-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2">
                      <ChevronDown className={cn('size-3.5 text-muted-foreground transition-transform', expanded && 'rotate-180')} aria-hidden />
                      {formatRelativeTime(r.started_at)}
                    </button>
                  </td>
                  <td className="px-3.5 py-2 whitespace-nowrap text-muted-foreground">{r.finished_at ? took(r) : 'running'}</td>
                  <td className="px-3.5 py-2 text-right" title={errs.length ? `${errs.length} with errors` : undefined}>{boardsCell(r.boards, r.errors)}</td>
                  <td className="px-3.5 py-2 text-right">{fmtNum(r.jobs_seen)}</td>
                  <td className="px-3.5 py-2 text-right">{fmtNum(r.jobs_new)}</td>
                  <td className="px-3.5 py-2 text-right">{fmtNum(r.jobs_expired)}</td>
                  <td className="px-3.5 py-2 text-right">{errs.length || '–'}</td>
                </tr>
                {expanded && (
                  <tr id={`run-${r.id}`} className="bg-muted/40">
                    <td colSpan={cols.length} className="px-3.5 pb-3 pt-1 font-normal">
                      <p className="text-xs text-muted-foreground">
                        Started {new Date(r.started_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' })}
                        {r.finished_at ? `, finished after ${took(r)}` : ', still running'}. {fmtNum(r.boards)} boards, {fmtNum(errs.length)} with errors.
                      </p>
                      {errs.length > 0
                        ? <ul className="mt-1.5 space-y-1">{errs.map((e, i) => <li key={i} className="break-words"><span className="font-medium text-foreground">{e.name}</span> <span className="text-muted-foreground">{e.reason}</span></li>)}</ul>
                        : <p className="mt-1 text-xs text-muted-foreground">Every board answered.</p>}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
