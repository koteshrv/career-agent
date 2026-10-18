/**
 * Which providers.json companies the local sync reads (GET/POST /api/portals). Every target is listed, not just
 * the ones already scraped: search, provider and sector filters, a checkbox per company, bulk on/off for what is
 * shown, and presets from the backend. The backend answers every change with the full active list, which wins.
 */
import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { get, post, HttpError } from '../../lib/selfhosted/client';
import { Input, Select } from '../ui/field';
import { Button } from '../ui/button';
import { SegmentedControl } from '../ui/segmented';
import { Skeleton } from '../ui/skeleton';
import { useToast } from '../ui/toast';
import { cn } from '../../lib/utils';

interface Portal {
  company: string;
  provider: string;
  domain: string;
  active?: boolean;
  /** Older backends' name for `active`. */
  is_active?: boolean;
  health_status?: string;
}
interface Preset { id: string; name: string; companies: string[] }
type Show = 'all' | 'on' | 'off';

const PAGE = 200;
const label = (s: string) => (s === 'unknown' ? 'Other' : s.replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase()));
const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PortalPicker({ className }: { className?: string }) {
  const toast = useToast();
  const [portals, setPortals] = useState<Portal[] | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState('');
  const [domain, setDomain] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get<Portal[]>('/api/portals')
      .then((list) => setPortals(list.map((p) => ({ ...p, active: p.active ?? p.is_active ?? false }))))
      .catch((e) => setError(say(e)));
    // An older backend has no presets; the picker works without them.
    get<{ presets: Preset[] }>('/api/portals/presets').then((r) => setPresets(r.presets.filter((p) => p.companies.length))).catch(() => undefined);
  }, []);

  const applyActive = (active: string[]) => {
    const on = new Set(active);
    setPortals((list) => list && list.map((p) => ({ ...p, active: on.has(p.company) })));
  };

  /** Bulk on/off. A backend without /bulk gets the same change through /toggle. */
  const setMany = async (companies: string[], active: boolean) => {
    if (!companies.length) return;
    setBusy(true);
    try {
      const res = await post<{ active: string[] }>('/api/portals/bulk', { companies, active }).catch((e) => {
        if (e instanceof HttpError && (e.status === 404 || e.status === 405)) return post<{ active: string[] }>('/api/portals/toggle', { companies, target_state: active });
        throw e;
      });
      applyActive(res.active);
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggle = (p: Portal) => {
    setPortals((list) => list && list.map((x) => (x.company === p.company ? { ...x, active: !p.active } : x))); // optimistic
    post<{ active: string[] }>('/api/portals/toggle', { companies: [p.company], target_state: !p.active })
      .then((res) => applyActive(res.active))
      .catch((e) => {
        setPortals((list) => list && list.map((x) => (x.company === p.company ? { ...x, active: p.active } : x)));
        toast(say(e), 'error');
      });
  };

  const providers = useMemo(() => [...new Set((portals ?? []).map((p) => p.provider))].sort(), [portals]);
  const domains = useMemo(() => [...new Set((portals ?? []).map((p) => p.domain))].sort(), [portals]);
  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      (portals ?? []).filter(
        (p) =>
          (!q || p.company.toLowerCase().includes(q)) &&
          (!provider || p.provider === provider) &&
          (!domain || p.domain === domain) &&
          (show === 'all' || (show === 'on') === Boolean(p.active))
      ),
    [portals, q, provider, domain, show]
  );
  const activeCount = (portals ?? []).filter((p) => p.active).length;

  if (error) return <p className="rounded-sm border border-warning/30 bg-warning-soft px-3 py-2.5 text-sm text-foreground">Could not load the company list: {error}</p>;
  if (!portals) return <div className={cn('space-y-2', className)}><Skeleton className="h-10" /><Skeleton className="h-64" /></div>;

  return (
    <div className={cn('space-y-4', className)}>
      <p className="text-sm text-foreground" aria-live="polite">
        <span className="font-medium tabular-nums">{activeCount.toLocaleString()}</span> of {portals.length.toLocaleString()} companies selected. Each sync reads their career sites; fewer companies means a faster sync.
      </p>

      {presets.length > 0 && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground">Presets</p>
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => {
              const on = p.companies.filter((c) => portals.some((x) => x.company === c && x.active)).length;
              const all = on === p.companies.length;
              return (
                <Button key={p.id} size="sm" variant={all ? 'primary' : 'secondary'} disabled={busy} aria-pressed={all} onClick={() => setMany(p.companies, !all)} title={all ? `Turn off all ${p.companies.length} ${p.name}` : `Add all ${p.companies.length} ${p.name}`}>
                  {p.name}
                  <span className="tabular-nums opacity-70">{on}/{p.companies.length}</span>
                </Button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" aria-label="Search companies" placeholder={`Search ${portals.length.toLocaleString()} companies`} value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} className="pl-8" />
        </div>
        <Select aria-label="Applicant system" value={provider} onChange={(e) => { setProvider(e.target.value); setLimit(PAGE); }}>
          <option value="">Any applicant system</option>
          {providers.map((p) => <option key={p} value={p}>{label(p)}</option>)}
        </Select>
        <Select aria-label="Sector" value={domain} onChange={(e) => { setDomain(e.target.value); setLimit(PAGE); }}>
          <option value="">Any sector</option>
          {domains.map((d) => <option key={d} value={d}>{label(d)}</option>)}
        </Select>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          ariaLabel="Show"
          size="sm"
          value={show}
          onChange={(v) => { setShow(v); setLimit(PAGE); }}
          options={[
            { value: 'all', label: 'All', count: portals.length },
            { value: 'on', label: 'Selected', count: activeCount },
            { value: 'off', label: 'Not selected', count: portals.length - activeCount },
          ]}
        />
        <div className="flex gap-2">
          <Button size="sm" disabled={busy || shown.every((p) => p.active)} onClick={() => setMany(shown.filter((p) => !p.active).map((p) => p.company), true)}>
            Select {shown.length === portals.length ? 'all' : `${shown.length.toLocaleString()} shown`}
          </Button>
          <Button size="sm" disabled={busy || !shown.some((p) => p.active)} onClick={() => setMany(shown.filter((p) => p.active).map((p) => p.company), false)}>
            Clear {shown.length === portals.length ? 'all' : 'shown'}
          </Button>
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="rounded-md border border-border bg-card p-4 text-sm text-muted-foreground">No company matches these filters.</p>
      ) : (
        <ul className="max-h-[480px] divide-y divide-border overflow-y-auto overscroll-contain rounded-md border border-border bg-card" aria-label="Companies">
          {shown.slice(0, limit).map((p) => (
            <li key={p.company}>
              <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 hover:bg-muted/60">
                <input type="checkbox" checked={Boolean(p.active)} onChange={() => toggle(p)} className="size-4 shrink-0 accent-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{p.company}</span>
                  <span className="block truncate text-xs text-muted-foreground">{label(p.provider)} · {label(p.domain)}</span>
                </span>
                {p.health_status && p.health_status !== 'UNKNOWN' && (
                  <span
                    className={cn('size-2 shrink-0 rounded-full', p.health_status === 'LIVE' ? 'bg-dot-green' : p.health_status === 'EMPTY' ? 'bg-border-strong' : 'bg-destructive')}
                    title={`Last health check: ${p.health_status.toLowerCase()}`}
                    aria-label={`Health ${p.health_status.toLowerCase()}`}
                  />
                )}
              </label>
            </li>
          ))}
          {shown.length > limit && (
            <li className="p-2 text-center">
              <Button size="sm" variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
                Show {Math.min(PAGE, shown.length - limit)} more of {(shown.length - limit).toLocaleString()}
              </Button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
