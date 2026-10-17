/**
 * Selfhosted run history, running tasks and the live log stream.
 * Ports career-agent's HistoryPage + LiveLogsModal onto web/'s primitives:
 * GET/DELETE /api/history, POST /api/run-sync, POST /api/tasks/{id}/cancel and
 * the /api/ws/logs socket, which carries plain log lines plus TASK_SYNC /
 * TASK_UPDATE JSON frames. Only reachable in selfhosted builds.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity as ActivityIcon, ChevronDown, ChevronRight, Clock, Hand, Play, RefreshCw, Trash2, X } from 'lucide-react';
import { del, get, post, runSync, ws } from '../../lib/selfhosted/client';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { EmptyState } from '../../components/ui/empty-state';
import { Page, PageHeader, Section } from '../../components/ui/page';
import { useToast } from '../../components/ui/toast';
import { cn } from '../../lib/utils';

interface SyncLog {
  id: number;
  timestamp: string;
  jobs_found: number;
  status: string;
  error_message?: string | null;
  trigger_source: string;
  detailed_logs?: string | null;
  raw_logs?: string | null;
}

interface Task {
  id: string;
  title: string;
  description?: string;
  status: string;
  progress?: number;
  error?: string | null;
}

interface CompanyResult {
  company?: string;
  status?: string;
  jobs_found?: number;
  message?: string;
}

const MAX_LINES = 2000;

function statusPill(status: string) {
  if (status === 'SUCCESS') return 'bg-success-soft text-success';
  if (status === 'RUNNING') return 'bg-warning-soft text-warning';
  return 'bg-destructive/10 text-destructive';
}

/** Per-company breakdown, dropping the targets that succeeded with nothing new. */
function breakdown(detailed: string | null | undefined): CompanyResult[] {
  if (!detailed) return [];
  try {
    const parsed = JSON.parse(detailed);
    return Array.isArray(parsed) ? parsed.filter((d: CompanyResult) => (d.jobs_found ?? 0) > 0 || !ok(d.status)) : [];
  } catch {
    return [];
  }
}

/** The engine reports "SUCCESS (lever)" — the ATS it used rides along in the status string. */
const ok = (status?: string) => !!status?.startsWith('SUCCESS');
const provider = (status?: string) => status?.match(/\(([^)]+)\)/)?.[1] ?? null;

function lineTone(line: string) {
  if (line.includes('- ERROR -') || line.includes('Exception')) return 'text-destructive';
  if (line.includes('- WARNING -')) return 'text-warning';
  return 'text-muted-foreground';
}

export function Activity() {
  const toast = useToast();
  const [logs, setLogs] = useState<SyncLog[] | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [rawLog, setRawLog] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [connected, setConnected] = useState(false);
  const tail = useRef<HTMLDivElement>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      setLogs(await get<SyncLog[]>('/api/history'));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
      setLogs([]);
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => { void load(); }, [load]);

  const running = (logs ?? []).some((l) => l.status === 'RUNNING');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(true), 4000);
    return () => clearInterval(t);
  }, [running, load]);

  // One socket for the whole page: plain lines are log output, JSON frames are task state.
  useEffect(() => {
    let socket: WebSocket | null = null;
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout>;
    let closed = false;

    const connect = () => {
      socket = ws();
      socket.onopen = () => { attempts = 0; setConnected(true); };
      socket.onmessage = (ev) => {
        const data = String(ev.data);
        if (data.startsWith('{')) {
          try {
            const frame = JSON.parse(data);
            // TASK_SYNC replays completed tasks too; only the live ones belong here.
            if (frame.type === 'TASK_SYNC') return setTasks((frame.tasks || []).filter((t: Task) => t.status === 'RUNNING'));
            if (frame.type === 'TASK_UPDATE') {
              const task: Task = frame.task;
              return setTasks((prev) => {
                const rest = prev.filter((t) => t.id !== task.id);
                return task.status === 'RUNNING' ? [...rest, task] : rest;
              });
            }
          } catch { /* not a frame: fall through and show it as a log line */ }
        }
        // The backend replays its whole buffer as one message on connect, task frames included.
        const fresh = data.split('\n').filter((l) => !l.startsWith('{"type": "TASK_'));
        setLines((prev) => [...prev, ...fresh].slice(-MAX_LINES));
      };
      socket.onclose = () => {
        setConnected(false);
        if (closed || attempts >= 5) return;
        retry = setTimeout(() => { attempts += 1; connect(); }, 2 ** attempts * 500);
      };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); socket?.close(); };
  }, []);

  useEffect(() => { tail.current?.scrollIntoView({ block: 'nearest' }); }, [lines]);

  const runNow = async () => {
    setStarting(true);
    try {
      await runSync();
      toast('Sync started in the background', 'success');
      setTimeout(() => void load(true), 800);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setStarting(false);
    }
  };

  const clearHistory = async () => {
    setConfirmClear(false);
    try {
      await del('/api/history');
      toast('History cleared', 'success');
      void load(true);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const cancel = async (id: string) => {
    try {
      await post(`/api/tasks/${id}/cancel`);
      toast('Cancellation requested', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  return (
    <Page width="wide">
      <PageHeader
        title="Activity"
        description="Every sync your local backend has run, what each target returned, and the live log stream."
        actions={
          <>
            <Button onClick={() => void load()} disabled={refreshing}>
              <RefreshCw className={refreshing ? 'animate-spin' : ''} />
              Refresh
            </Button>
            <Button variant="danger" onClick={() => setConfirmClear(true)} disabled={!logs?.length}>
              <Trash2 />
              Clear
            </Button>
            <Button variant="primary" onClick={runNow} disabled={starting || running}>
              <Play className={starting ? 'animate-pulse' : ''} />
              {running ? 'Running' : starting ? 'Starting' : 'Run sync now'}
            </Button>
          </>
        }
      />

      {tasks.length > 0 && (
        <Section id="tasks" title="Running now">
          <ul className="divide-y divide-border rounded-md border border-border bg-card">
            {tasks.map((t) => (
              <li key={t.id} className="px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block text-base font-medium text-foreground">{t.title}</span>
                    <span className="block truncate text-sm text-muted-foreground">{t.description}</span>
                  </span>
                  <span className="text-sm tabular-nums text-muted-foreground">{t.progress ?? 0}%</span>
                  <Button size="sm" variant="danger" onClick={() => cancel(t.id)}>
                    <X />
                    Cancel
                  </Button>
                </div>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-primary transition-[width]" style={{ width: `${t.progress ?? 0}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section
        id="runs"
        title="Run history"
        description="Local scrape targets only; community-synced jobs are not logged here."
      >
        {logs === null ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : logs.length === 0 ? (
          <EmptyState
            icon={<ActivityIcon />}
            title="No runs yet"
            body={<>Run a sync now, or wait for the next scheduled scan (<Link to="/settings#alerts" className="underline underline-offset-2">Settings, Alerts and schedule</Link>).</>}
          />
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border bg-card">
            {logs.map((log) => {
              const details = breakdown(log.detailed_logs);
              const open = expanded === log.id;
              const expandable = !!log.error_message || details.length > 0;
              return (
                <li key={log.id}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => expandable && setExpanded(open ? null : log.id)}
                      aria-expanded={expandable ? open : undefined}
                      disabled={!expandable}
                      className={cn('flex min-w-0 flex-1 items-center gap-3 text-left', expandable && 'cursor-pointer')}
                    >
                      {expandable ? (
                        open ? <ChevronDown className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <span className="size-4 shrink-0" />
                      )}
                      <span className="min-w-0">
                        <span className="block text-base font-medium text-foreground">
                          {log.jobs_found} {log.jobs_found === 1 ? 'job' : 'jobs'}
                        </span>
                        <span className="block truncate text-sm text-muted-foreground">
                          {new Date(log.timestamp).toLocaleString()} · {log.error_message || (expandable ? 'See the per-target breakdown' : 'No issues')}
                        </span>
                      </span>
                    </button>
                    <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-muted px-2.5 text-sm font-medium text-muted-foreground">
                      {log.trigger_source === 'CRON' ? <Clock className="size-3.5" /> : <Hand className="size-3.5" />}
                      {log.trigger_source === 'CRON' ? 'Cron' : 'Manual'}
                    </span>
                    <span className={cn('inline-flex h-7 items-center rounded-full px-2.5 text-sm font-medium', statusPill(log.status))}>
                      {log.status.charAt(0) + log.status.slice(1).toLowerCase()}
                    </span>
                    {log.raw_logs && (
                      <Button size="sm" onClick={() => setRawLog(log.raw_logs || '')}>
                        Logs
                      </Button>
                    )}
                  </div>
                  {open && (
                    <div className="space-y-4 border-t border-border bg-muted/40 p-4">
                      {log.error_message && (
                        <pre className="max-h-60 overflow-auto rounded-sm border border-destructive/30 bg-destructive/5 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-destructive">
                          {log.error_message}
                        </pre>
                      )}
                      {details.length > 0 && (
                        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {details.map((d, i) => (
                            <li key={i} className="rounded-sm border border-border bg-card p-3">
                              <div className="flex items-start justify-between gap-2">
                                <span className="min-w-0 truncate text-sm font-medium text-foreground">{d.company}</span>
                                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', statusPill(d.status === 'SKIPPED' ? 'RUNNING' : ok(d.status) ? 'SUCCESS' : 'FAILED'))}>
                                  {ok(d.status) ? `${d.jobs_found} jobs` : d.status === 'SKIPPED' ? 'Skipped' : 'Failed'}
                                </span>
                              </div>
                              {(provider(d.status) || d.message) && (
                                <p className="mt-1.5 text-xs text-muted-foreground">{[provider(d.status), d.message].filter(Boolean).join(' · ')}</p>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section
        id="live"
        title="Live logs"
        description="Streamed from the backend over a websocket while this page is open."
        actions={
          <>
            <span className="inline-flex h-7 items-center gap-1.5 rounded-sm bg-muted px-2.5 text-sm font-medium text-muted-foreground">
              <span aria-hidden="true" className={cn('size-2 rounded-full', connected ? 'bg-success' : 'bg-muted-foreground')} />
              {connected ? 'Connected' : 'Disconnected'}
            </span>
            <Button size="sm" onClick={() => setLines([])} disabled={lines.length === 0}>
              <Trash2 />
              Clear
            </Button>
          </>
        }
      >
        <div className="h-72 overflow-auto rounded-md border border-border bg-card p-3">
          {lines.length === 0 ? (
            <p className="font-mono text-xs text-muted-foreground">Waiting for output…</p>
          ) : (
            lines.map((line, i) => (
              <p key={i} className={cn('font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap', lineTone(line))}>
                {line}
              </p>
            ))
          )}
          <div ref={tail} />
        </div>
      </Section>

      <Dialog open={rawLog !== null} onClose={() => setRawLog(null)} title="Run output" size="lg">
        <pre className="max-h-[60vh] overflow-auto rounded-sm border border-border bg-muted p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-foreground select-text">
          {rawLog || 'No output captured for this run.'}
        </pre>
      </Dialog>

      <Dialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="Clear run history?"
        description="Every recorded sync run and its captured output is deleted. Your jobs are untouched."
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmClear(false)}>Keep</Button>
            <Button variant="danger" onClick={clearHistory}>Clear</Button>
          </>
        }
      />
    </Page>
  );
}
