import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Page, PageHeader } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { PageSkeleton } from '../components/ui/skeleton';
import { ApiError } from '../lib/saas/client';
import {
  adminAudit, adminOverview, adminPayments, adminSystem, adminReportsSeen, adminRun, type AdminOverview, type AdminTask,
} from './api';
import { Err, Pill, Stat, Table, Td, errText, num, useLoad, when } from './AdminKit';
import { AdminUsers } from './AdminUsers';
import { AdminJobs } from './AdminJobs';
import { AdminReports } from './AdminReports';
import { NotFound } from './NotFound';

const TABS = [
  ['overview', 'Overview'], ['users', 'Users'], ['jobs', 'Jobs'], ['payments', 'Payments'],
  ['reports', 'Reports'], ['tasks', 'Tasks'], ['system', 'System'], ['audit', 'Audit log'],
] as const;

/**
 * /:tab under /admin/ on the dashboard host (ops-api proxies to the API). Whether the viewer is an admin is the API's call: every /v1/admin route answers 404
 * to anyone else, so a 404 on the overview renders the ordinary not-found page.
 */
export function Admin() {
  const { tab } = useParams();
  const overview = useLoad(adminOverview);
  if (overview.error && !overview.data) {
    if (/not signed in/i.test(overview.error)) {
      return <Page width="narrow" footer={false}><p className="py-12">Your dashboard session has ended. <a href="/" className="underline underline-offset-4">Sign in at the dashboard</a>, then reload.</p></Page>;
    }
    return /not found|404/i.test(overview.error) ? <NotFound /> : <Page width="wide" footer={false}><Err>{overview.error}</Err></Page>;
  }
  if (!overview.data) return <PageSkeleton label="Loading admin" />;
  if (!tab) return <Navigate to="/overview" replace />;
  const current = TABS.find(([id]) => id === tab)?.[0];
  if (!current) return <NotFound />;

  return (
    <Page width="wide" footer={false}>
      <PageHeader
        title="Admin"
        description="Owner tools. Every change here is written to the audit log."
        actions={<><a href="/" className="text-sm underline underline-offset-4">Dashboard</a><a href="/cdn-cgi/access/logout" className="text-sm underline underline-offset-4">Sign out</a></>}
        tabs={
          <nav aria-label="Admin sections" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
            {TABS.map(([id, label]) => (
              <Link
                key={id} to={`/${id}`} aria-current={id === current ? 'page' : undefined}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xs px-3 text-sm font-medium transition-colors ${id === current ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
              >
                {label}
                {id === 'reports' && overview.data!.reports_unread > 0 && (
                  <span className="rounded-full bg-destructive px-1.5 text-xs text-destructive-foreground tabular-nums">{overview.data!.reports_unread}</span>
                )}
              </Link>
            ))}
          </nav>
        }
      />
      {current === 'overview' && <Overview o={overview.data} reload={overview.reload} />}
      {current === 'users' && <AdminUsers />}
      {current === 'jobs' && <AdminJobs />}
      {current === 'payments' && <Payments />}
      {current === 'reports' && <Reports onSeen={overview.reload} />}
      {current === 'tasks' && <Tasks onDone={overview.reload} />}
      {current === 'system' && <System />}
      {current === 'audit' && <Audit />}
    </Page>
  );
}

function Overview({ o, reload }: { o: AdminOverview; reload: () => void }) {
  const pct = o.embeddings.done != null && o.embeddings.needed != null && o.embeddings.done + o.embeddings.needed > 0
    ? Math.round((100 * o.embeddings.done) / (o.embeddings.done + o.embeddings.needed)) : null;
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
        <Stat label="Users" value={num(o.users.total)} sub={`+${o.users.signups_24h} in 24h · +${o.users.signups_7d} in 7d`} />
        <Stat label="By plan" value={`${num(o.users.by_plan.free)} free`} sub={`${num(o.users.by_plan.basic)} basic · ${num(o.users.by_plan.pro)} pro`} />
        <Stat label="Active paid passes" value={num(o.active_passes)} />
        <Stat label="Credits used this month" value={num(o.credits_used_this_month)} />
        <Stat label="AI requests today" value={num(o.ai_requests_today.total)} sub={`${num(o.ai_requests_today.ok)} ok · $${o.ai_requests_today.cost_usd.toFixed(2)}`} />
        <Stat label="Jobs visible" value={num(o.jobs.visible)} sub={`${num(o.jobs.active)} active · ${num(o.jobs.total)} total`} />
        <Stat
          label="Embeddings" value={o.embeddings.enabled ? num(o.embeddings.done) : 'off'}
          sub={o.embeddings.enabled ? `${num(o.embeddings.needed)} to do${pct != null ? ` · ${pct}%` : ''}` : 'pgvector missing'}
        />
        <Stat label="Unread reports" value={num(o.reports_unread)} sub={<Link to="/reports" className="underline underline-offset-4">Open</Link>} />
      </div>
      <Button className="mt-4" size="sm" onClick={reload}>Refresh</Button>
    </>
  );
}

function System() {
  const { data, error, reload } = useLoad(adminSystem);
  if (error) return <Err>{error}</Err>;
  if (!data) return <PageSkeleton label="Loading system" />;
  if (!data.configured) return <p className="text-sm text-muted-foreground">Set OPS_URL and OPS_TOKEN on the API to show the host, AI usage and pipeline here.</p>;
  const h = data.host;
  const gb = (n?: number) => (n ? `${(n / 1e9).toFixed(0)} GB` : '–');
  return (
    <div className="space-y-8">
      {h ? (
        <section>
          <h2 className="mb-2 text-lg font-semibold">Host: {h.host}</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="CPU" value={h.cpuPercent != null ? `${h.cpuPercent}%` : '–'} sub={h.load ? `load ${h.load.map((x) => x.toFixed(1)).join(' ')}` : undefined} />
            <Stat label="Memory" value={`${gb(h.memory?.used)} / ${gb(h.memory?.total)}`} />
            <Stat label="Temperature" value={h.temperatureC != null ? `${h.temperatureC}°C` : '–'} />
            <Stat label="Uptime" value={`${Math.floor((h.uptimeSeconds ?? 0) / 3600)} h`} />
          </div>
          {h.disks?.length ? (
            <div className="mt-3"><Table head={['Disk', 'Used', 'Total']}>
              {h.disks.map((d, i) => <tr key={i}><Td>{d.mount ?? d.path}</Td><Td className="tabular-nums">{gb(d.used)}</Td><Td className="tabular-nums">{gb(d.total)}</Td></tr>)}
            </Table></div>
          ) : null}
        </section>
      ) : <Err>The ops dashboard did not answer.</Err>}
      <section>
        <h2 className="mb-2 text-lg font-semibold">AI usage{data.ai?.day ? ` (${data.ai.day})` : ''}</h2>
        {data.ai?.slots?.length ? (
          <Table head={['Key', 'Model', 'Requests', 'In', 'Out', '429s']}>
            {data.ai.slots.map((x, i) => (
              <tr key={i}><Td>{x.key}</Td><Td>{x.model}</Td><Td className="tabular-nums">{num(x.requests ?? 0)}</Td><Td className="tabular-nums">{num(x.in_tokens ?? 0)}</Td><Td className="tabular-nums">{num(x.out_tokens ?? 0)}</Td><Td className="tabular-nums">{num(x.r429 ?? 0)}</Td></tr>
            ))}
          </Table>
        ) : <p className="text-sm text-muted-foreground">No AI usage recorded today.</p>}
      </section>
      <section>
        <h2 className="mb-2 text-lg font-semibold">Pipeline and supervisor</h2>
        <pre className="max-h-80 overflow-auto rounded-md border border-border bg-muted p-3 text-xs">{JSON.stringify({ pipeline: data.pipeline, supervisor: data.supervisor }, null, 2)}</pre>
      </section>
      <div className="flex items-center gap-4">
        <Button size="sm" onClick={reload}>Refresh</Button>
        <a href="https://dash.careeragent.fyi" target="_blank" rel="noopener noreferrer" className="text-sm underline underline-offset-4">Full ops dashboard (charts, logs, traffic map)</a>
      </div>
    </div>
  );
}

function Payments() {
  const { data, error } = useLoad(adminPayments);
  if (error) return <Err>{error}</Err>;
  if (!data) return <PageSkeleton label="Loading payments" />;
  const tone = (s: string) => (s === 'paid' || s === 'active' ? 'ok' : s === 'canceled' || s === 'failed' ? 'bad' : 'muted') as 'ok' | 'bad' | 'muted';
  return (
    <div className="space-y-8">
      <section>
        <h2 className="mb-2 text-lg font-semibold">Invoices</h2>
        <Table head={['Date', 'User', 'Provider', 'Amount', 'Status']}>
          {data.invoices.map((i) => (
            <tr key={i.id}>
              <Td>{when(i.issued_at)}</Td><Td>{i.email ?? 'deleted user'}</Td><Td>{i.provider}</Td>
              <Td className="tabular-nums">{i.currency} {i.amount}</Td><Td><Pill tone={tone(i.status)}>{i.status}</Pill></Td>
            </tr>
          ))}
        </Table>
        {data.invoices.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No invoices yet.</p>}
      </section>
      <section>
        <h2 className="mb-2 text-lg font-semibold">Subscriptions and passes</h2>
        <Table head={['Created', 'User', 'Plan', 'Provider', 'Status', 'Ends', 'Kind']}>
          {data.subscriptions.map((s) => (
            <tr key={s.id}>
              <Td>{when(s.created_at)}</Td><Td>{s.email ?? 'deleted user'}</Td><Td>{s.plan}</Td><Td>{s.provider}</Td>
              <Td><Pill tone={tone(s.status)}>{s.status}</Pill></Td><Td>{when(s.current_period_end)}</Td>
              <Td>{s.provider === 'admin' ? 'granted' : s.once ? 'one-time' : s.cancel_at_period_end ? 'ends at period end' : 'recurring'}</Td>
            </tr>
          ))}
        </Table>
        {data.subscriptions.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No subscriptions yet.</p>}
      </section>
    </div>
  );
}

function Reports({ onSeen }: { onSeen: () => void }) {
  useEffect(() => { adminReportsSeen().then(onSeen, () => {}); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  return <AdminReports embedded />;
}

const TASKS: { id: AdminTask; title: string; text: string }[] = [
  { id: 'embed', title: 'Embed jobs and profiles', text: 'Makes the missing or stale embeddings (capped per day). Run before matching.' },
  { id: 'match', title: 'Match', text: 'Starts the background run that scores each paid user’s new jobs. Returns at once; it continues for minutes.' },
  { id: 'digest', title: 'Send digests', text: 'Emails the pending match digest to Pro users who opted in. Sends real emails.' },
];

function Tasks({ onDone }: { onDone: () => void }) {
  const [running, setRunning] = useState<AdminTask | null>(null);
  const [out, setOut] = useState<Record<string, { ok: boolean; text: string }>>({});
  const run = async (t: AdminTask) => {
    if (!window.confirm(`Run "${t}" now on production data?`)) return;
    setRunning(t);
    try {
      const r = await adminRun(t);
      setOut((o) => ({ ...o, [t]: { ok: true, text: `${(r.ms / 1000).toFixed(1)}s\n${JSON.stringify(r.summary, null, 2)}` } }));
      onDone();
    } catch (e) {
      setOut((o) => ({ ...o, [t]: { ok: false, text: e instanceof ApiError && e.status === 409 ? 'Already running.' : errText(e) } }));
    } finally {
      setRunning(null);
    }
  };
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {TASKS.map((t) => (
        <div key={t.id} className="flex flex-col rounded-md border border-border bg-card p-4">
          <h2 className="font-semibold text-foreground">{t.title}</h2>
          <p className="mt-1 flex-1 text-sm text-muted-foreground">{t.text}</p>
          <Button className="mt-3 self-start" size="sm" variant="primary" loading={running === t.id} disabled={running !== null} onClick={() => run(t.id)}>Run {t.id}</Button>
          {out[t.id] && (
            <pre className={`mt-3 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-xs bg-muted p-2 text-xs ${out[t.id].ok ? 'text-foreground' : 'text-destructive'}`} role="status">{out[t.id].text}</pre>
          )}
        </div>
      ))}
    </div>
  );
}

function Audit() {
  const { data, error, busy, reload } = useLoad(adminAudit);
  if (error) return <Err>{error}</Err>;
  if (!data) return <PageSkeleton label="Loading audit log" />;
  return (
    <>
      <Table head={['When', 'Admin', 'Action', 'Target', 'Detail']}>
        {data.items.map((a) => (
          <tr key={a.id}>
            <Td>{when(a.created_at)}</Td><Td>{a.admin_email}</Td><Td><Pill>{a.action}</Pill></Td>
            <Td className="max-w-48 truncate font-mono text-xs" >{a.target ?? '-'}</Td>
            <Td className="max-w-80 truncate font-mono text-xs"><span title={JSON.stringify(a.detail)}>{JSON.stringify(a.detail)}</span></Td>
          </tr>
        ))}
      </Table>
      {data.items.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Nothing recorded yet.</p>}
      <Button className="mt-3" size="sm" loading={busy} onClick={reload}>Refresh</Button>
    </>
  );
}
