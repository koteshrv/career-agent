import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { confirmDialog } from '../components/ui/confirm';
import { Page, PageHeader } from '../components/ui/page';
import { Logo } from '../components/Logo';
import { Button } from '../components/ui/button';
import { PageSkeleton } from '../components/ui/skeleton';
import { ApiError } from '../lib/saas/client';
import {
  adminAudit, adminCsvUrl, adminGrowth, adminOverview, adminPayments, adminRun, type AdminOverview, type AdminTask, type ReportCounts,
} from './api';
import { Err, Pill, RefreshCtx, Stat, Table, Td, errText, num, useLoad, when } from './AdminKit';
import { REFRESH_CHOICES, hms, readRefresh, saveRefresh } from './refresh';
import { AdminCosts } from './AdminCosts';
import { AdminErrors } from './AdminErrors';
import { AdminUsers } from './AdminUsers';
import { AdminAiUsage } from './AdminAiUsage';
import { AdminJobs } from './AdminJobs';
import { AdminReports } from './AdminReports';
import { AdminFeatures } from './AdminFeatures';
import { AdminAnnouncement } from './AdminAnnouncement';
import { AdminReferrals } from './AdminReferrals';
import { System } from './AdminSystem';
import { NotFound } from './NotFound';
import { AdminLiveStrip } from './AdminLiveStrip';
import { AdminActivityFeed } from './AdminActivityFeed';
import { AdminProduct } from './AdminProduct';
import { AdminEmail } from './AdminEmail';
import { AdminNotifications } from './AdminNotifications';
import { AdminSearch } from './AdminSearch';

const TABS = [
  ['overview', 'Overview'], ['activity', 'Activity'], ['product', 'Product'], ['users', 'Users'], ['ai-usage', 'AI usage'], ['costs', 'Costs'], ['errors', 'Errors'], ['jobs', 'Jobs'], ['payments', 'Payments'], ['referrals', 'Referrals'],
  ['reports', 'Reports'], ['announcement', 'Announcement'], ['features', 'Features'], ['email', 'Email'], ['notifications', 'Notifications'], ['tasks', 'Tasks'], ['system', 'System'], ['search', 'Search'], ['audit', 'Audit log'],
] as const;

/**
 * /:tab under /admin/ on the dashboard host (ops-api proxies to the API). Whether the viewer is an admin is the API's call: every /v1/admin route answers 404
 * to anyone else, so a 404 on the overview renders the ordinary not-found page.
 */
export function Admin() {
  const [tick, setTick] = useState(0);
  const [updated, setUpdated] = useState<Date | null>(null);
  const [failed, setFailed] = useState(false);
  const [every, setEvery] = useState(readRefresh);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const touch = useCallback((ok = true) => { setFailed(!ok); if (ok) setUpdated(new Date()); }, []);
  useEffect(() => {
    const onVis = () => {
      const v = document.visibilityState === 'visible';
      setVisible(v);
      if (v && every > 0) setTick((t) => t + 1); // catch up at once when the tab comes back
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [every]);
  useEffect(() => {
    if (!every) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') setTick((n) => n + 1); }, every * 1000);
    return () => clearInterval(t);
  }, [every]);
  const ctx = useMemo(() => ({ tick, touch }), [tick, touch]);
  return (
    <RefreshCtx.Provider value={ctx}>
      <AdminHeader updated={updated} failed={failed} every={every} visible={visible} onEvery={(n) => { setEvery(n); saveRefresh(n); }} />
      <AdminBody />
    </RefreshCtx.Provider>
  );
}

/** Same bar as the ops dashboard (web/src/App.tsx header): logo left, then links, who is signed in, "updated" and the refresh interval on the right. */
function AdminHeader({ updated, failed, every, visible, onEvery }: { updated: Date | null; failed: boolean; every: number; visible: boolean; onEvery: (n: number) => void }) {
  const [email, setEmail] = useState('');
  useEffect(() => {
    fetch('/v1/whoami', { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).then((j) => setEmail(typeof j?.email === 'string' ? j.email : '')).catch(() => {});
  }, []);
  return (
    <header className="z-10 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-background px-4 py-3">
      <h1 className="text-base leading-[22px] font-medium"><a href="/admin/" aria-label="CareerAgent admin" className="inline-flex"><Logo markSize={26} /></a><span className="sr-only"> admin</span></h1>
      <div className="ml-auto flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[13px]">
        <a href="/" className="underline">Dashboard</a>
        <a href="/cdn-cgi/access/logout" className="underline">Sign out</a>
        <span>{email}</span>
        <span className="text-muted-foreground" role="status">updated {hms(updated)}{every > 0 && !visible ? ', paused' : ''}{failed && <span className="text-destructive">, last refresh failed</span>}</span>
        <label className="flex items-center gap-1.5">refresh every
          <select aria-label="Auto-refresh" value={every} onChange={(e) => onEvery(Number(e.target.value))} className="h-8 rounded-[8px] border border-border-strong bg-background px-2">
            {REFRESH_CHOICES.map((n) => <option key={n} value={n}>{n ? `${n} s` : 'Off'}</option>)}
          </select>
        </label>
      </div>
    </header>
  );
}

function AdminBody() {
  const { tab } = useParams();
  const nav = useNavigate();
  const overview = useLoad(adminOverview);
  const [live, setLive] = useState<ReportCounts | null>(null); // counts from the Reports tab, fresher than the overview
  if (overview.error && !overview.data) {
    if (/not signed in/i.test(overview.error)) {
      return <Page width="narrow" footer={false}><p className="py-12">Your dashboard session has ended. <a href="/" className="underline underline-offset-4">Sign in at the dashboard</a>, then reload.</p></Page>;
    }
    return /not found|404/i.test(overview.error) ? <NotFound /> : <Page width="wide" footer={false}><Err>{overview.error}</Err></Page>;
  }
  // The tabs load in parallel with the overview (it only decides 404 and the Reports badge), not after it.
  if (!tab) return <Navigate to="/overview" replace />;
  const current = TABS.find(([id]) => id === tab)?.[0];
  if (!current) return <NotFound />;
  const reports = live ?? overview.data?.reports;

  return (
    <Page width="wide" footer={false}>
      <PageHeader
        title="Admin"
        description="Owner tools. Every change here is written to the audit log."
        tabs={
          <>
          {/* Phones: one menu (a scrolled row hid most of the 17 tabs). Wider: every tab visible, wrapping. */}
          <select aria-label="Admin section" value={current} onChange={(e) => nav(`/${e.target.value}`)} className="h-10 w-full rounded-[8px] border border-border-strong bg-background px-3 text-sm sm:hidden">
            {TABS.map(([id, label]) => <option key={id} value={id}>{label}{id === 'reports' && reports?.new ? ` (${reports.new} new)` : ''}</option>)}
          </select>
          <nav aria-label="Admin sections" className="hidden flex-wrap gap-1 sm:flex">
            {TABS.map(([id, label]) => (
              <Link
                key={id} to={`/${id}`} aria-current={id === current ? 'page' : undefined}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xs px-3 text-sm font-medium transition-colors ${id === current ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
              >
                {label}
                {id === 'reports' && reports && reports.new > 0 && (
                  <span
                    className="rounded-full bg-foreground px-1.5 text-xs text-background tabular-nums"
                    title={Object.entries(reports).map(([s, n]) => `${n} ${s}`).join(' · ')}
                  ><span className="sr-only">New: </span>{reports.new}</span>
                )}
              </Link>
            ))}
          </nav>
          </>
        }
      />
      {current === 'overview' && (overview.data ? <Overview o={overview.data} reload={overview.reload} /> : <PageSkeleton label="Loading overview" />)}
      {current === 'activity' && <AdminActivityFeed />}
      {current === 'product' && <AdminProduct />}
      {current === 'users' && <AdminUsers />}
      {current === 'ai-usage' && <AdminAiUsage />}
      {current === 'costs' && <AdminCosts />}
      {current === 'errors' && <AdminErrors />}
      {current === 'jobs' && <AdminJobs />}
      {current === 'payments' && <Payments />}
      {current === 'referrals' && <AdminReferrals />}
      {current === 'reports' && <AdminReports onCounts={setLive} />}
      {current === 'features' && <AdminFeatures />}
      {current === 'announcement' && <AdminAnnouncement onChange={overview.reload} />}
      {current === 'email' && <AdminEmail />}
      {current === 'notifications' && <AdminNotifications />}
      {current === 'tasks' && <Tasks onDone={overview.reload} />}
      {current === 'system' && <System />}
      {current === 'search' && <AdminSearch />}
      {current === 'audit' && <Audit />}
    </Page>
  );
}

function Overview({ o, reload }: { o: AdminOverview; reload: () => void }) {
  const pct = o.embeddings.done != null && o.embeddings.needed != null && o.embeddings.done + o.embeddings.needed > 0
    ? Math.round((100 * o.embeddings.done) / (o.embeddings.done + o.embeddings.needed)) : null;
  return (
    <>
      <AdminLiveStrip />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
        <Stat label="Users" value={num(o.users.total)} sub={`+${o.users.signups_24h} in 24h · +${o.users.signups_7d} in 7d`} />
        <Stat label="By plan" value={`${num(o.users.by_plan.free)} free`} sub={`${num(o.users.by_plan.pro)} on a paid plan or pass`} />
        <Stat label="Active paid passes" value={num(o.active_passes)} />
        <Stat label="Credits used this month" value={num(o.credits_used_this_month)} />
        <Stat label="AI requests today" value={num(o.ai_requests_today.total)} sub={`${num(o.ai_requests_today.ok)} ok · $${o.ai_requests_today.cost_usd.toFixed(2)}`} />
        <Stat label="Jobs visible" value={num(o.jobs.visible)} sub={`${num(o.jobs.active)} active · ${num(o.jobs.total)} total`} />
        <Stat
          label="Embeddings" value={o.embeddings.enabled ? num(o.embeddings.done) : 'off'}
          sub={o.embeddings.enabled ? `${num(o.embeddings.needed)} to do${pct != null ? ` · ${pct}%` : ''}` : 'pgvector missing'}
        />
        <Stat label="Reports to triage" value={num(o.reports.new)} sub={<><span>{o.reports.seen} seen · {o.reports.handled} handled · </span><Link to="/reports" className="underline underline-offset-4">Open</Link></>} />
        <Stat
          label="Announcement"
          value={o.announcement ? (o.announcement.live ? 'Live' : o.announcement.active ? 'Scheduled' : 'Off') : 'None'}
          sub={<>{o.announcement && <span className="block max-w-full truncate">{o.announcement.text}</span>}<Link to="/announcement" className="underline underline-offset-4">{o.announcement ? 'Edit' : 'Set one'}</Link></>}
        />
      </div>
      <Growth />
      <Button className="mt-4" size="sm" onClick={reload}>Refresh</Button>
    </>
  );
}

/** Signups per day, activity, free-to-paid and MRR from provider-paid subscriptions (granted passes earn nothing). */
function Growth() {
  const { data: g, error } = useLoad(adminGrowth);
  if (error) return <Err>{error}</Err>;
  if (!g) return null;
  const max = Math.max(1, ...g.signups_by_day.map((x) => x.signups));
  return (
    <section className="mt-6 space-y-3">
      <h2 className="text-lg font-semibold">Growth</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Active users" value={num(g.active_7d)} sub={`7 days · ${num(g.active_30d)} in 30`} />
        <Stat label="Ever paid" value={`${g.conversion_pct}%`} sub={`${num(g.ever_paid)} of ${num(g.users)} users`} />
        <Stat label="Paying now" value={num(g.paying)} />
        <Stat label="MRR" value={`₹${num(g.mrr_inr)}`} sub="provider-paid, per month" />
      </div>
      <figure>
        <svg viewBox="0 0 600 80" preserveAspectRatio="none" className="h-20 w-full" role="img" aria-label={`Signups per day for 30 days, peak ${max}`}>
          {g.signups_by_day.map((x, i) => {
            const h = (x.signups / max) * 72;
            return <rect key={x.day} x={i * 20 + 2} y={78 - h} width="16" height={Math.max(h, 1)} className="fill-primary/70"><title>{`${x.day}: ${x.signups} signups`}</title></rect>;
          })}
        </svg>
        <figcaption className="text-xs text-muted-foreground">Signups per day, last 30 days (peak {max}).</figcaption>
      </figure>
    </section>
  );
}

function Payments() {
  const { data, error } = useLoad(adminPayments);
  if (error) return <Err>{error}</Err>;
  if (!data) return <PageSkeleton label="Loading payments" />;
  const tone = (s: string) => (s === 'paid' || s === 'active' ? 'ok' : s === 'canceled' || s === 'failed' ? 'bad' : 'muted') as 'ok' | 'bad' | 'muted';
  return (
    <div className="space-y-8">
      <p className="text-sm"><a href={adminCsvUrl('payments')} className="underline underline-offset-4" download>Export invoices as CSV</a></p>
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

const TASKS: { id: AdminTask; title: string; text: string }[] = [
  { id: 'embed', title: 'Embed jobs and profiles', text: 'Makes the missing or stale embeddings (capped per day). Run before matching.' },
  { id: 'match', title: 'Match', text: 'Starts the background run that scores each paid user’s new jobs. Returns at once; it continues for minutes.' },
  { id: 'digest', title: 'Send digests', text: 'Emails the pending match digest to Pro users who opted in. Sends real emails.' },
];

function Tasks({ onDone }: { onDone: () => void }) {
  const [running, setRunning] = useState<AdminTask | null>(null);
  const [out, setOut] = useState<Record<string, { ok: boolean; text: string }>>({});
  const run = async (t: AdminTask) => {
    if (!await confirmDialog(`Run "${t}" now on production data?`, 'Run')) return;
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
