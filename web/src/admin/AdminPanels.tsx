import { useState } from 'react';
import { Select } from '../components/ui/field';
import { adminCronRuns, adminExtension, adminRetention, type CronRun } from './api';
import { Bars, Err, Pill, Stat, Table, Td, Time, num, useLoad, when } from './AdminKit';

const dur = (ms: number | null) => (ms == null ? '-' : ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
const runTone = (s: string) => (s === 'ok' ? 'ok' : s === 'error' || s === 'timeout' ? 'bad' : 'muted') as 'ok' | 'bad' | 'muted';
const bad = (r: Pick<CronRun, 'status'>) => r.status === 'timeout' || r.status === 'error';

/** Contract section 2: every cron entry point's runs, a statement timeout shown as its own red status. */
export function CronRuns() {
  const [job, setJob] = useState('');
  const [status, setStatus] = useState('');
  const { data, error } = useLoad(() => adminCronRuns({ job, status }), [job, status]);
  const jobs = data?.summary.map((s) => s.job) ?? [];
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">Background jobs</h2>
        <Select aria-label="Job" className="w-32" value={job} onChange={(e) => setJob(e.target.value)}>
          <option value="">All jobs</option>{jobs.map((j) => <option key={j} value={j}>{j}</option>)}
        </Select>
        <Select aria-label="Status" className="w-32" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option><option value="ok">ok</option><option value="error">error</option><option value="timeout">timeout</option><option value="running">running</option>
        </Select>
      </div>
      <Err>{error}</Err>
      {data && (
        <>
          <Table head={['Job', 'Last run', 'Last status', 'OK 24h', 'Failed 24h', 'Avg 24h']}>
            {data.summary.map((s) => (
              <tr key={s.job} className={s.last_status === 'timeout' || s.fail_24h > 0 ? 'bg-destructive/5' : ''}>
                <Td className="font-medium">{s.job}</Td>
                <Td>{s.last_run_at ? <Time at={s.last_run_at} /> : '-'}</Td>
                <Td>{s.last_status ? <Pill tone={runTone(s.last_status)}>{s.last_status}</Pill> : '-'}</Td>
                <Td className="tabular-nums">{num(s.ok_24h)}</Td>
                <Td className={`tabular-nums ${s.fail_24h > 0 ? 'font-semibold text-destructive' : ''}`}>{num(s.fail_24h)}</Td>
                <Td className="tabular-nums">{dur(s.avg_ms_24h)}</Td>
              </tr>
            ))}
          </Table>
          {data.summary.length === 0 && <p className="text-sm text-muted-foreground">No runs recorded yet.</p>}
          <details>
            <summary className="cursor-pointer text-sm underline underline-offset-4">Recent runs ({data.items.length})</summary>
            <div className="mt-2">
              <Table head={['Started', 'Job', 'Status', 'Duration', 'Error']}>
                {data.items.map((r) => (
                  <tr key={r.id} className={bad(r) ? 'bg-destructive/5' : ''}>
                    <Td><Time at={r.started_at} /></Td><Td>{r.job}</Td>
                    <Td><Pill tone={runTone(r.status)}>{r.status}</Pill></Td>
                    <Td className="tabular-nums">{dur(r.duration_ms)}</Td>
                    <Td className="max-w-96 truncate text-xs"><span title={r.error ?? undefined}>{r.error ?? '-'}</span></Td>
                  </tr>
                ))}
              </Table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

/** Contract section 3: what the nightly prune keeps. */
export function Retention() {
  const { data, error } = useLoad(adminRetention);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Retention</h2>
      <Err>{error}</Err>
      {data && (
        <>
          <p className="text-sm text-muted-foreground">Events, the error log and cron runs older than {data.days} days are pruned nightly. AI requests and the audit log are never pruned.</p>
          <Table head={['Table', 'Rows', 'Oldest row']}>
            {data.tables.map((t) => <tr key={t.name}><Td className="font-mono text-xs">{t.name}</Td><Td className="tabular-nums">{num(t.rows)}</Td><Td>{t.oldest ? <Time at={t.oldest} /> : '-'}</Td></tr>)}
          </Table>
        </>
      )}
    </section>
  );
}

/** Contract section 7: who has the extension (users who opened the site with it installed), on the Product tab. */
export function ExtensionPanel() {
  const { data, error } = useLoad(() => adminExtension(30));
  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold">Extension (last 30 days)</h3>
      <Err>{error}</Err>
      {data && (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Users with the extension" value={num(data.installed_users)} sub="seen at least once" />
            <Stat label="Active 7 days" value={num(data.active_7d)} />
            <Stat label="Active 1 day" value={num(data.active_1d)} />
          </div>
          {data.daily.length > 0 && (
            <Bars
              label={`Extension users per day, peak ${Math.max(...data.daily.map((d) => d.users))}`} caption="Users with the extension seen per day."
              data={data.daily.map((d) => ({ key: d.day, value: d.users, title: `${d.day}: ${d.users} users` }))}
            />
          )}
          {data.versions.length > 0 && (
            <Table head={['Version', 'Users']}>
              {data.versions.map((v) => <tr key={v.version}><Td className="font-mono text-xs">{v.version}</Td><Td className="tabular-nums">{num(v.users)}</Td></tr>)}
            </Table>
          )}
          {data.users?.length > 0 && (
            <Table head={['User', 'Version', 'Last seen', 'Applies', 'Autofills']}>
              {data.users.map((u) => <tr key={u.id}><Td><a className="underline underline-offset-4" href={`/admin/users/${u.id}`}>{u.email}</a></Td><Td className="font-mono text-xs">{u.version ?? '-'}</Td><Td>{when(u.last_seen)}</Td><Td className="tabular-nums">{u.applies}</Td><Td className="tabular-nums">{u.autofills}</Td></tr>)}
            </Table>
          )}
          {data.installed_users === 0 && <p className="text-sm text-muted-foreground">No extension events yet.</p>}
        </>
      )}
    </section>
  );
}
