import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Input, Select } from '../components/ui/field';
import { adminError, adminErrors, type ErrorFilter, type ErrorRow } from './api';
import { Err, Pill, Table, Td, Time, errText, useOnTick, when } from './AdminKit';

const SINCE = { '24h': 1, '7d': 7, '30d': 30 } as const;
const sinceIso = (k: keyof typeof SINCE) => new Date(Date.now() - SINCE[k] * 86_400_000).toISOString();
const tone = (s: number | null) => (s != null && s >= 500 ? 'bad' : 'muted') as 'bad' | 'muted';

/** The error log (contract section 1): api 5xx, cron failures and client errors; search by request id; a row opens its detail. */
export function AdminErrors() {
  const [since, setSince] = useState<keyof typeof SINCE>('7d');
  const [source, setSource] = useState('');
  const [status, setStatus] = useState('');
  const [route, setRoute] = useState('');
  const [q, setQ] = useState('');
  const [reqId, setReqId] = useState('');
  const [filter, setFilter] = useState<ErrorFilter>({});
  const [items, setItems] = useState<ErrorRow[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  // Text fields apply once typing stops. `since` is rebuilt per request so "24h" stays 24h as time passes.
  useEffect(() => {
    const t = setTimeout(() => setFilter({ source, status, route: route.trim(), q: q.trim(), req_id: reqId.trim() }), 350);
    return () => clearTimeout(t);
  }, [source, status, route, q, reqId]);

  const load = useCallback(async (f: ErrorFilter, before?: number, quiet = false) => {
    if (!quiet) setBusy(true);
    try {
      const res = await adminErrors(f.req_id ? f : { ...f, since: sinceIso(since) }, before);
      setItems((cur) => (before != null ? [...cur, ...res.items] : quiet ? mergeTop(cur, res.items) : res.items));
      if (before != null || !quiet) setNext(res.next_before);
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [since]);
  useEffect(() => { void load(filter); }, [load, filter]);
  useOnTick(() => { void load(filter, undefined, true); });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Request id
          <Input className="w-64 font-mono text-xs" placeholder="paste an x-request-id" value={reqId} onChange={(e) => setReqId(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Search message
          <Input type="search" className="w-56" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Route
          <Input className="w-44" placeholder="/v1/…" value={route} onChange={(e) => setRoute(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Status
          <Select className="w-28" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any</option><option value="500">500</option><option value="502">502</option><option value="503">503</option><option value="504">504</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Source
          <Select className="w-28" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">Any</option><option value="api">api</option><option value="cron">cron</option><option value="client">client</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Since
          <Select className="w-24" value={since} onChange={(e) => setSince(e.target.value as keyof typeof SINCE)}>
            {Object.keys(SINCE).map((k) => <option key={k} value={k}>{k}</option>)}
          </Select>
        </label>
        <Button size="sm" onClick={() => void load(filter)} loading={busy && items.length === 0}>Refresh</Button>
      </div>
      <Err>{error}</Err>
      <Table head={['When', 'Status', 'Source', 'Route', 'User', 'Message', 'Request id']}>
        {items.map((r) => (
          <tr key={r.id} onClick={() => setOpen(r.id)} className={`cursor-pointer hover:bg-muted/50 ${open === r.id ? 'bg-muted' : ''}`}>
            <Td className="text-muted-foreground"><Time at={r.at} /></Td>
            <Td>{r.status != null ? <Pill tone={tone(r.status)}>{r.status}</Pill> : '-'}</Td>
            <Td>{r.source}</Td>
            <Td className="max-w-56 truncate font-mono text-xs"><button type="button" className="text-left underline-offset-4 hover:underline" onClick={() => setOpen(r.id)}>{r.method ? `${r.method} ` : ''}{r.route ?? '-'}</button></Td>
            <Td className="text-xs">{r.user_email ?? (r.user_id ? r.user_id.slice(0, 8) : '-')}</Td>
            <Td className="max-w-md truncate text-xs">{r.message ?? '-'}</Td>
            <Td className="font-mono text-xs text-muted-foreground">{r.req_id ?? '-'}</Td>
          </tr>
        ))}
      </Table>
      {!busy && !error && items.length === 0 && <p className="text-sm text-muted-foreground">No errors for this filter.</p>}
      {next != null && <Button size="sm" loading={busy} onClick={() => void load(filter, next)}>Load older</Button>}
      {open != null && <Detail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Auto-refresh: rows newer than the top of the list go on top; nothing already loaded moves. */
const mergeTop = (cur: ErrorRow[], fresh: ErrorRow[]) => {
  const top = cur[0]?.id ?? 0;
  const add = fresh.filter((r) => r.id > top);
  return add.length ? [...add, ...cur] : cur;
};

/** Right-hand drawer with the full row (stack, body excerpt, request id with a copy button). Esc or the backdrop closes it. */
function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const [row, setRow] = useState<ErrorRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setRow(null); setError(null);
    adminError(id).then(setRow, (e) => setError(errText(e)));
  }, [id]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked: the id is selectable */ }
  };
  return (
    <div className="fixed inset-0 z-20 flex justify-end bg-foreground/30" onClick={onClose}>
      <aside role="dialog" aria-label="Error detail" className="h-full w-full max-w-2xl space-y-4 overflow-y-auto border-l border-border bg-background p-5 text-sm shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Error #{id}</h2>
          <Button size="sm" onClick={onClose}>Close</Button>
        </div>
        <Err>{error}</Err>
        {!row && !error && <p className="text-muted-foreground" role="status">Loading…</p>}
        {row && (
          <>
            <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5">
              <dt className="text-muted-foreground">When</dt><dd>{when(row.at)}</dd>
              <dt className="text-muted-foreground">Status</dt><dd>{row.status ?? '-'} <span className="text-muted-foreground">({row.source})</span></dd>
              <dt className="text-muted-foreground">Route</dt><dd className="break-all font-mono text-xs">{row.method} {row.route ?? '-'}</dd>
              <dt className="text-muted-foreground">User</dt>
              <dd>{row.user_id ? <Link to={`/users/${row.user_id}`} className="underline underline-offset-4">{row.user_email ?? row.user_id}</Link> : '-'}</dd>
              <dt className="text-muted-foreground">Request id</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <code className="break-all font-mono text-xs">{row.req_id ?? '-'}</code>
                {row.req_id && <Button size="sm" onClick={() => void copy(row.req_id!)}>{copied ? 'Copied' : 'Copy'}</Button>}
              </dd>
              <dt className="text-muted-foreground">Browser</dt><dd className="break-all text-xs">{row.ua ?? '-'}</dd>
            </dl>
            <Block title="Message" text={row.message} />
            <Block title="Body excerpt (secrets redacted)" text={row.body_excerpt} />
            <Block title="Stack" text={row.stack} />
          </>
        )}
      </aside>
    </div>
  );
}

const Block = ({ title, text }: { title: string; text?: string | null }) => (
  <section>
    <h3 className="mb-1 font-semibold">{title}</h3>
    {text ? <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-xs bg-muted p-2 text-xs">{text}</pre> : <p className="text-muted-foreground">-</p>}
  </section>
);
