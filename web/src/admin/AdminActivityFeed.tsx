import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminActivityFeed, jobUrl, type ActivityFilter, type AdminActivityFeedItem } from './api';
import { Chip, Err, Pill, Table, Td, Time, errText, useOnTick } from './AdminKit';
import { actorOf, dayRange, prependNew } from './activityLogic';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/field';

const FILTER_TYPES = [
  { id: 'signup', label: 'Signups' },
  { id: 'login', label: 'Logins' },
  { id: 'signin', label: 'Sign-ins' },
  { id: 'payment', label: 'Invoices' },
  { id: 'search', label: 'Searches' },
  { id: 'job_view', label: 'Job views' },
  { id: 'apply_click', label: 'Applies' },
  { id: 'resume_build', label: 'Resumes' },
  { id: 'ai_call', label: 'AI calls' },
  { id: 'ai_fail', label: 'AI fails' },
  { id: 'out_of_credits', label: 'Out of credits' },
  { id: 'payment_ok', label: 'Payments' },
  { id: 'client_error', label: 'Client errors' },
  { id: 'api_error', label: 'API errors' },
  { id: 'extension_seen', label: 'Extension seen' },
  { id: 'extension_apply', label: 'Extension apply' },
  { id: 'extension_autofill', label: 'Extension autofill' },
] as const;

const RANGES = [
  { min: 0, label: 'Any time' }, { min: 5, label: '5 min' }, { min: 15, label: '15 min' },
  { min: 60, label: '1 hour' }, { min: 360, label: '6 hours' }, { min: 1440, label: '24 hours' },
] as const;
const STATUSES = [{ id: '', label: 'Any' }, { id: 'ok', label: 'OK' }, { id: 'failed', label: 'Failed' }, { id: '429', label: '429' }, { id: '500', label: '500' }] as const;

const DEFAULT_RANGE = 15;

const BAD = new Set(['ai_fail', 'client_error', 'api_error', 'out_of_credits']);
const OK = new Set(['signup', 'payment_ok', 'apply_click', 'extension_apply']);
const tone = (type: string, status?: string | number | null) =>
  BAD.has(type) || (typeof status === 'number' && status >= 400) ? 'bad' : OK.has(type) ? 'ok' : 'muted';

export function AdminActivityFeed() {
  const [types, setTypes] = useState<string[]>([]);
  const [userQ, setUserQ] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rangeMin, setRangeMin] = useState(DEFAULT_RANGE);
  const [open, setOpen] = useState(false);
  const [system, setSystem] = useState(false); // system rows (our own embed/enrichment jobs) are hidden unless asked for
  const [items, setItems] = useState<AdminActivityFeedItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Text inputs apply a moment after typing stops, so each keystroke is not a request.
  const [filter, setFilter] = useState<ActivityFilter>({ types: [], user: '', status: '', system: false });
  useEffect(() => {
    const next: ActivityFilter = { types, user: userQ.trim(), status: status.trim(), system, ...(rangeMin ? { rangeMin } : dayRange(from, to)) };
    const t = setTimeout(() => setFilter((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next)), 350);
    return () => clearTimeout(t);
  }, [types, userQ, status, system, from, to, rangeMin]);

  const load = useCallback(async (f: ActivityFilter, before?: string) => {
    if (before) setLoadingMore(true); else setBusy(true);
    setError(null);
    try {
      const res = await adminActivityFeed(f, before);
      setItems((prev) => (before ? [...prev, ...(res.items || [])] : res.items || []));
      setNext(res.next || null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => { void load(filter); }, [load, filter]);

  // Auto-refresh: fetch the newest page and add what is new on top; filters, loaded pages and scroll stay.
  useOnTick(() => {
    if (busy || loadingMore) return;
    adminActivityFeed(filter).then((res) => setItems((cur) => prependNew(cur, res.items || []))).catch(() => {});
  });

  useEffect(() => {
    if (!sentinelRef.current || !next || busy || loadingMore) return;
    const observer = new IntersectionObserver((entries) => { if (entries[0].isIntersecting) void load(filter, next); }, { rootMargin: '300px' });
    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [load, next, busy, loadingMore, filter]);

  const toggleType = (t: string) => setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  const activeCount = (types.length ? 1 : 0) + (userQ ? 1 : 0) + (status ? 1 : 0) + (from || to ? 1 : 0) + (system ? 1 : 0) + (!from && !to && rangeMin !== DEFAULT_RANGE ? 1 : 0);
  const summary = from || to ? `${from || '…'} to ${to || 'now'}` : (RANGES.find((r) => r.min === rangeMin)?.label ?? '');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Button size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Filters{activeCount > 0 ? ` (${activeCount})` : ''} {open ? '▴' : '▾'}</Button>
        <span className="text-xs text-muted-foreground">{summary}{status ? ` · ${status}` : ''}{types.length ? ` · ${types.length} type${types.length > 1 ? 's' : ''}` : ''}{userQ ? ` · ${userQ}` : ''}{system ? ' · incl. system' : ''}</span>
        <Button size="sm" onClick={() => void load(filter)} loading={busy && items.length === 0}>Refresh</Button>
        {activeCount > 0 && <Button size="sm" variant="ghost" onClick={() => { setTypes([]); setUserQ(''); setStatus(''); setFrom(''); setTo(''); setRangeMin(DEFAULT_RANGE); setSystem(false); }}>Reset</Button>}
      </div>

      {open && (
        <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3 text-sm">
          <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">User
          <Input type="search" className="w-56" placeholder="email or id" value={userQ} onChange={(e) => setUserQ(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">From
          <Input type="date" className="w-40" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setRangeMin(0); }} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">To
          <Input type="date" className="w-40" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setRangeMin(0); }} />
        </label>
        <label className="flex h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={system} onChange={(e) => setSystem(e.target.checked)} /> Show system events
        </label>
          </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Time window">
          <span className="mr-1">Period</span>
          {RANGES.map((r) => <Chip key={r.min} on={rangeMin === r.min && (r.min > 0 || (!from && !to))} onClick={() => { setRangeMin(r.min); if (r.min) { setFrom(''); setTo(''); } }}>{r.label}</Chip>)}
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Status">
          <span className="mr-1">Status</span>
          {STATUSES.map((st) => <Chip key={st.id} on={status === st.id} onClick={() => setStatus(st.id)}>{st.label}</Chip>)}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter activity by type">
        <Chip on={types.length === 0} onClick={() => setTypes([])}>All</Chip>
        {FILTER_TYPES.map(({ id, label }) => <Chip key={id} on={types.includes(id)} onClick={() => toggleType(id)}>{label}</Chip>)}
      </div>
        </div>
      )}

      <Err>{error}</Err>

      <Table head={['Time', 'Who', 'Type', 'Summary', 'Status']}>
        {items.map((it, idx) => {
          const actor = actorOf(it);
          return (
            <tr key={`${it.at}-${it.user_id || actor}-${idx}`} className={`hover:bg-muted/50 ${actor === 'system' ? 'text-muted-foreground' : ''}`}>
              <Td className="text-muted-foreground"><Time at={it.at} /></Td>
              <Td>
                {actor === 'user' && it.user_id ? (
                  <Link to={`/users/${it.user_id}`} className="font-mono text-xs underline underline-offset-4">{it.email || it.user_id.slice(0, 8)}</Link>
                ) : actor === 'system' ? (
                  <span className="text-xs italic" title="Our own background job (embedding, enrichment), not a person">system</span>
                ) : (
                  <span className="text-xs text-muted-foreground" title="A browser that is not signed in">visitor</span>
                )}
              </Td>
              <Td><Pill tone={actor === 'system' ? 'muted' : tone(it.type, it.status)}>{it.type}</Pill></Td>
              <Td className="max-w-md truncate !whitespace-normal text-xs text-foreground">{it.job_id ? <a href={jobUrl(it.job_id)} target="_blank" rel="noreferrer" className="underline underline-offset-4">{it.summary}</a> : it.summary}</Td>
              <Td>
                {it.status !== null && it.status !== undefined ? (
                  <span className={`font-mono text-xs ${typeof it.status === 'number' && it.status >= 400 ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}>{it.status}</span>
                ) : <span className="text-muted-foreground">-</span>}
              </Td>
            </tr>
          );
        })}
      </Table>

      {!busy && !error && items.length === 0 && <p className="mt-4 text-sm text-muted-foreground">No activity recorded for this filter.</p>}

      <div ref={sentinelRef} className="py-2 text-center">
        {next && <Button size="sm" loading={loadingMore} onClick={() => void load(filter, next)}>{loadingMore ? 'Loading older activity…' : 'Load older'}</Button>}
      </div>
    </div>
  );
}
