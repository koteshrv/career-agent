import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Input, Select, Textarea } from '../components/ui/field';
import { SegmentedControl } from '../components/ui/segmented';
import { useToast } from '../components/ui/toast';
import {
  adminBulkReports, adminHideJob, adminPatchReport, adminReportsSeen, listAdminReports, type AdminReport, type ReportCounts, type ReportStatus,
} from './api';
import { Err, Pill, Time, errText, num } from './AdminKit';

const STATUS_TONE: Record<ReportStatus, 'bad' | 'warn' | 'ok' | 'muted'> = { new: 'bad', seen: 'warn', handled: 'ok', dismissed: 'muted' };
const TYPE_LABEL: Record<string, string> = { bug: 'Bug', job: 'Bad job (feedback)', idea: 'Idea', other: 'Other', job_report: 'Job report' };
const key = (r: AdminReport) => `${r.source}:${r.id}`;
const EMPTY: ReportCounts = { new: 0, seen: 0, handled: 0, dismissed: 0 };

/** Triage inbox: feedback and job reports with a status, an internal note, filters and bulk actions. */
export function AdminReports({ onCounts }: { onCounts: (c: ReportCounts) => void }) {
  const toast = useToast();
  const [status, setStatus] = useState('new');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [items, setItems] = useState<AdminReport[]>([]);
  const [counts, setCounts] = useState<ReportCounts>(EMPTY);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const seq = useRef(0);

  const take = (c: ReportCounts) => { setCounts(c); onCounts(c); };
  const load = async (before?: string) => {
    const mine = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      // `to` is a day: include all of it.
      const res = await listAdminReports({ status, type, from: from ? new Date(from).toISOString() : '', to: to ? new Date(new Date(to).getTime() + 86400e3).toISOString() : '' }, before);
      if (mine !== seq.current) return;
      setItems((cur) => (before ? [...cur, ...res.items] : res.items));
      setMore(res.items.length >= 50);
      take(res.counts);
      if (!before) setPicked(new Set());
    } catch (e) { if (mine === seq.current) setError(errText(e)); } finally { if (mine === seq.current) setBusy(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [status, type, from, to]);

  const patch = (r: AdminReport, b: { status?: ReportStatus; note?: string }, done?: string) =>
    adminPatchReport(r, b).then((res) => {
      take(res.counts);
      // A row that no longer matches the status filter leaves the list.
      setItems((cur) => cur.flatMap((x) => (key(x) !== key(r) ? [x] : status && res.report.status !== status ? [] : [{ ...x, ...res.report }])));
      if (done) toast(done, 'success');
    }, (e) => { toast(errText(e), 'error'); throw e; });

  const bulk = async (to: ReportStatus) => {
    const chosen = items.filter((r) => picked.has(key(r)));
    setWorking(true);
    try {
      const res = await adminBulkReports(chosen, to);
      toast(`${res.changed} marked ${to}`, 'success');
      await load();
    } catch (e) { toast(errText(e), 'error'); } finally { setWorking(false); }
  };
  const markAllSeen = async () => {
    setWorking(true);
    try { const r = await adminReportsSeen(); toast(`${r.count} marked seen`, 'success'); await load(); } catch (e) { toast(errText(e), 'error'); } finally { setWorking(false); }
  };

  const allPicked = items.length > 0 && items.every((r) => picked.has(key(r)));
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SegmentedControl<string>
          ariaLabel="Status" size="sm" value={status} onChange={setStatus}
          options={[{ value: '', label: 'All' }, ...(['new', 'seen', 'handled', 'dismissed'] as const).map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1), count: counts[s] }))]}
        />
        <Select aria-label="Type" className="h-8 w-40 text-sm" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Any type</option>
          {Object.entries(TYPE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">From
          <Input type="date" className="h-8 w-36 px-2 text-sm" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">To
          <Input type="date" className="h-8 w-36 px-2 text-sm" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></label>
        {(type || from || to) && <Button size="sm" variant="ghost" onClick={() => { setType(''); setFrom(''); setTo(''); }}>Clear filters</Button>}
        <Button size="sm" className="sm:ml-auto" disabled={working || counts.new === 0} onClick={markAllSeen}>Mark all new as seen</Button>
      </div>

      <div className="mt-3 flex min-h-9 flex-wrap items-center gap-2 border-y border-border py-1.5 text-sm">
        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={allPicked} disabled={items.length === 0}
            onChange={() => setPicked(allPicked ? new Set() : new Set(items.map(key)))} />
          <span className={picked.size ? 'text-foreground' : 'text-muted-foreground'}>{picked.size ? `${picked.size} selected` : 'Select all'}</span>
        </label>
        {picked.size > 0 && (
          <>
            <Button size="sm" variant="primary" loading={working} onClick={() => bulk('handled')}>Mark handled</Button>
            <Button size="sm" disabled={working} onClick={() => bulk('seen')}>Mark seen</Button>
            <Button size="sm" disabled={working} onClick={() => bulk('dismissed')}>Dismiss</Button>
          </>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{num(items.length)} shown{more ? '+' : ''}</span>
      </div>

      <Err>{error}</Err>
      <ul className="divide-y divide-border">
        {items.map((r) => (
          <Row key={key(r)} r={r} picked={picked.has(key(r))}
            onPick={() => setPicked((p) => { const n = new Set(p); if (n.has(key(r))) n.delete(key(r)); else n.add(key(r)); return n; })}
            patch={patch}
            onHidden={(hidden) => setItems((cur) => cur.map((x) => (x.job && x.job.id === r.job?.id ? { ...x, job: { ...x.job, hidden } } : x)))} />
        ))}
      </ul>
      {busy && items.length === 0 && <p role="status" className="py-6 text-sm text-muted-foreground">Loading reports…</p>}
      {!busy && !error && items.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">{status === 'new' && !type && !from && !to ? 'Nothing new. Inbox zero.' : 'No reports match these filters.'}</p>
      )}
      {more && !error && <Button className="mt-3" size="sm" loading={busy} onClick={() => load(items[items.length - 1].created_at)}>Load more</Button>}
    </div>
  );
}

function Row({ r, picked, onPick, patch, onHidden }: {
  r: AdminReport; picked: boolean; onPick: () => void; onHidden: (hidden: boolean) => void;
  patch: (r: AdminReport, b: { status?: ReportStatus; note?: string }, done?: string) => Promise<void>;
}) {
  const toast = useToast();
  const [note, setNote] = useState<string | null>(null); // null: closed
  const [hiding, setHiding] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (name: string, fn: () => Promise<unknown>) => { setBusy(name); try { await fn(); } catch { /* shown by the caller's toast */ } finally { setBusy(null); } };
  const set = (s: ReportStatus) => run(s, () => patch(r, { status: s }));

  return (
    <li className={`py-3 text-sm ${picked ? 'bg-muted/60' : ''}`}>
      <div className="flex items-start gap-3">
        <input type="checkbox" aria-label="Select report" className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" checked={picked} onChange={onPick} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <Pill tone={STATUS_TONE[r.status]}>{r.status}</Pill>
            <span className="font-medium text-foreground">{TYPE_LABEL[r.type] ?? r.type}</span>
            {r.source === 'job_report' && <span>{r.kind_or_reason.replace(/_/g, ' ')}</span>}
            <Time at={r.created_at} />
            {r.user_email
              ? <Link to={`/users?open=${r.user_id}`} className="underline underline-offset-4 hover:text-foreground">{r.user_email}</Link>
              : r.source === 'job_report' && <span title={r.visitor_id ? `visitor ${r.visitor_id}` : 'reported before reporters were recorded'}>anonymous · ip {r.reporter_ip ?? '?'}</span>}
            {r.handled_by && r.handled_at && <span>by {r.handled_by.split('@')[0]}, <Time at={r.handled_at} /></span>}
          </p>
          {r.message && <p className="mt-1 whitespace-pre-wrap break-words text-foreground">{r.message}</p>}
          {r.page_url && <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">{r.page_url}</p>}
          {r.job && (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-muted-foreground">
              <span>{r.job.title}, {r.job.company}</span>
              <a href={r.job.url} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-foreground">posting</a>
              {r.job.hidden && <Pill>hidden</Pill>}
            </p>
          )}
          {r.admin_note && note === null && <p className="mt-1.5 border-l-2 border-border-strong pl-2 text-muted-foreground"><span className="text-xs uppercase tracking-wide">Note </span>{r.admin_note}</p>}

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {r.status !== 'handled' && <Button size="sm" variant="secondary" loading={busy === 'handled'} onClick={() => set('handled')}>Handled</Button>}
            {r.status !== 'dismissed' && <Button size="sm" loading={busy === 'dismissed'} onClick={() => set('dismissed')}>Dismiss</Button>}
            {r.status === 'new' && <Button size="sm" variant="ghost" loading={busy === 'seen'} onClick={() => set('seen')}>Seen</Button>}
            {r.status !== 'new' && <Button size="sm" variant="ghost" loading={busy === 'new'} onClick={() => set('new')}>Reopen</Button>}
            <Button size="sm" variant="ghost" onClick={() => setNote(note === null ? r.admin_note ?? '' : null)}>{r.admin_note ? 'Edit note' : 'Note'}</Button>
            {r.job && !r.job.hidden && <Button size="sm" variant="danger" onClick={() => setHiding(hiding === null ? '' : null)}>Hide job</Button>}
          </div>

          {note !== null && (
            <form className="mt-2 flex flex-col gap-2 sm:max-w-xl" onSubmit={(e) => { e.preventDefault(); void run('note', async () => { await patch(r, { note }, 'Note saved'); setNote(null); }); }}>
              <Textarea aria-label="Internal note" rows={2} maxLength={2000} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="Internal note, never shown to the user" />
              <div className="flex gap-2"><Button type="submit" size="sm" variant="primary" loading={busy === 'note'}>Save note</Button><Button size="sm" variant="ghost" onClick={() => setNote(null)}>Cancel</Button></div>
            </form>
          )}
          {hiding !== null && r.job && (
            <form className="mt-2 flex flex-col gap-2 sm:max-w-xl sm:flex-row" onSubmit={(e) => {
              e.preventDefault();
              void run('hide', async () => { await adminHideJob(r.job!.id, hiding); onHidden(true); setHiding(null); toast('Job hidden', 'success'); await patch(r, { status: 'handled' }); }).catch(() => {});
            }}>
              <Input aria-label="Reason for hiding the job" required maxLength={200} autoFocus className="h-8 text-sm" value={hiding} onChange={(e) => setHiding(e.target.value)} placeholder="Reason (audit log), then the report is marked handled" />
              <Button type="submit" size="sm" variant="danger" loading={busy === 'hide'}>Hide and mark handled</Button>
            </form>
          )}
        </div>
      </div>
    </li>
  );
}
