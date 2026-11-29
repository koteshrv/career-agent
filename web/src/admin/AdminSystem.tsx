import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { PageSkeleton } from '../components/ui/skeleton';
import { adminApiMetrics, adminSystem, type AdminApiMetrics, type AdminSystem } from './api';
import { useCallback } from 'react';
import { Err, Pill, Stat, Table, Td, errText, num, useOnTick, when } from './AdminKit';
import { CronRuns, Retention } from './AdminPanels';

const GB = 1024 ** 3;
const gb = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? `${(n / GB).toFixed(n >= 100 * GB ? 0 : 1)} GB` : '-');
const pct = (a?: number | null, b?: number | null) => (typeof a === 'number' && typeof b === 'number' && b > 0 ? Math.round((100 * a) / b) : null);
const fix = (n: unknown, d = 1) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(d) : '-');
const arr = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);
const ago = (iso?: string) => {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return '-';
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const uptime = (s?: number | null) => (typeof s === 'number' ? (s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} m`) : '-');
const HOT = 85; // degrees C

/** Used / total as a thin bar, warning colour at 90% and up. */
const Bar = ({ value }: { value: number | null }) => (
  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
    <div className={`h-full ${value != null && value >= 90 ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${Math.min(100, value ?? 0)}%` }} />
  </div>
);

export function System() {
  const [data, setData] = useState<AdminSystem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setBusy(true);
    try { setData(await adminSystem()); setError(null); setAt(new Date()); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  useOnTick(() => { void load(); });

  // API health, cron runs and retention come from the API itself: they render at once instead of waiting on the host sample (~0.4 s).
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <span role="status">Host data updated {at ? at.toLocaleTimeString() : '-'} · refresh interval is set in the header</span>
        <Button size="sm" onClick={load} loading={busy}>Refresh</Button>
        {error && <Err>{error}</Err>}
        <a href="https://dash.careeragent.fyi" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">Full ops dashboard</a>
      </div>
      <ApiHealth />
      <CronRuns />
      <Retention />
      {!data ? (!error && <PageSkeleton label="Loading host" />)
        : !data.configured ? <p className="text-sm text-muted-foreground">Set OPS_URL and OPS_TOKEN on the API to show the host, AI usage and pipeline here.</p>
        : <><Host h={data.host} /><Ai ai={data.ai} /><Pipeline p={data.pipeline} /><Supervisor s={data.supervisor} /></>}
    </div>
  );
}


function ApiHealth() {
  const [windowMin, setWindowMin] = useState<15 | 60 | 1440>(60);
  const [data, setData] = useState<AdminApiMetrics | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (win: 15 | 60 | 1440) => {
    setBusy(true);
    setError(null);
    try {
      const res = await adminApiMetrics(win);
      setData(res);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(windowMin); }, [load, windowMin]);
  useOnTick(() => { void load(windowMin); });

  const totals = data?.totals ?? { count: 0, errors5xx: 0, p95_ms: 0 };
  const routes = data?.routes ?? [];

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold">API health</h2>
          <div className="flex items-center gap-1 rounded-xs bg-muted p-0.5 text-xs">
            {([15, 60, 1440] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWindowMin(w)}
                className={`rounded-xs px-2 py-0.5 font-medium transition-colors ${
                  windowMin === w
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {w === 1440 ? '24h' : w === 60 ? '1h' : `${w}m`}
              </button>
            ))}
          </div>
        </div>

        <Button
          size="sm"
          onClick={() => void load(windowMin)}
          loading={busy}
        >
          Refresh
        </Button>
      </div>

      {error ? (
        <p className="text-sm text-muted-foreground">API metrics unavailable ({error})</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Total requests" value={num(totals.count)} sub={`in last ${windowMin === 1440 ? '24h' : windowMin === 60 ? '1h' : `${windowMin}m`}`} />
            <Stat
              label="5xx errors"
              value={totals.errors5xx > 0 ? <span className="text-destructive">{num(totals.errors5xx)}</span> : num(totals.errors5xx)}
              sub={<Pill tone={totals.errors5xx > 0 ? 'bad' : 'ok'}>{totals.errors5xx > 0 ? 'Errors present' : 'Healthy'}</Pill>}
            />
            <Stat label="Overall p95 latency" value={`${totals.p95_ms ?? 0} ms`} sub="approx histogram" />
            <Stat label="Tracking since" value={data?.since ? ago(data.since) : '-'} sub="ring buffer window" />
          </div>

          {routes.length > 0 ? (
            <Table head={['Route template', 'Requests', '4xx', '5xx', 'p50', 'p95']}>
              {routes.map((r) => (
                <tr key={r.route} className="hover:bg-muted/50">
                  <Td className="font-mono text-xs font-medium text-foreground">{r.route}</Td>
                  <Td className="tabular-nums">{num(r.count)}</Td>
                  <Td className="tabular-nums">
                    {r.errors4xx > 0 ? <span className="text-muted-foreground font-semibold">{num(r.errors4xx)}</span> : '0'}
                  </Td>
                  <Td className="tabular-nums">
                    {r.errors5xx > 0 ? <Pill tone="bad">{num(r.errors5xx)}</Pill> : '0'}
                  </Td>
                  <Td className="tabular-nums">{r.p50_ms ?? '-'} ms</Td>
                  <Td className="tabular-nums font-medium">{r.p95_ms ?? '-'} ms</Td>
                </tr>
              ))}
            </Table>
          ) : (
            !busy && <p className="text-sm text-muted-foreground">No route metrics recorded in this window.</p>
          )}
        </>
      )}
    </section>
  );
}

function Host({ h }: { h: AdminSystem['host'] }) {
  if (!h) return <Err>The ops dashboard did not answer for the host.</Err>;
  const m = h.memory, l = h.load, g = h.gpu;
  const memPct = pct(m?.used, m?.total);
  const hot = typeof h.temperatureC === 'number' && h.temperatureC > HOT;
  const containers = arr(h.containers);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Host{h.host ? `: ${h.host}` : ''}</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
        <Stat label="CPU" value={typeof h.cpuPercent === 'number' ? `${fix(h.cpuPercent, 0)}%` : '-'} sub={l ? `load ${fix(l.one, 2)} / ${fix(l.five, 2)} / ${fix(l.fifteen, 2)} on ${l.cores ?? '?'} cores` : undefined} />
        <Stat label="Memory" value={`${gb(m?.used)} / ${gb(m?.total)}`} sub={<>{memPct != null ? `${memPct}% used` : ''}{m?.swapTotal ? ` · swap ${gb(m.swapUsed)} / ${gb(m.swapTotal)}` : ''}</>} />
        <Stat
          label="Temperature"
          value={<span className={hot ? 'text-destructive' : undefined}>{typeof h.temperatureC === 'number' ? `${fix(h.temperatureC, 0)}°C` : '-'}</span>}
          sub={hot ? <span className="text-destructive">Above {HOT}°C</span> : undefined}
        />
        <Stat label="Uptime" value={uptime(h.uptimeSeconds)} sub={h.at ? `sample ${ago(h.at)}` : undefined} />
        {g && (
          <Stat
            label={`GPU${g.name ? `: ${g.name}` : ''}`} value={typeof g.utilization === 'number' ? `${fix(g.utilization, 0)}%` : '-'}
            sub={`${fix(g.temperature, 0)}°C · VRAM ${fix((g.memory_used ?? NaN) / 1024)} / ${fix((g.memory_total ?? NaN) / 1024)} GB`}
          />
        )}
      </div>
      {arr(h.disks).length > 0 && (
        <Table head={['Disk', 'Used', 'Total', 'Use']}>
          {arr(h.disks).map((d, i) => {
            const p = pct(d.used, d.total);
            return <tr key={i}><Td>{d.path ?? '-'}</Td><Td className="tabular-nums">{gb(d.used)}</Td><Td className="tabular-nums">{gb(d.total)}</Td><Td className="w-40"><span className="tabular-nums">{p != null ? `${p}%` : '-'}</span><Bar value={p} /></Td></tr>;
          })}
        </Table>
      )}
      {containers.length > 0 && (
        <Table head={['Container', 'State', 'Status']}>
          {containers.map((c, i) => (
            <tr key={i}><Td>{c.name ?? '-'}</Td><Td><Pill tone={c.state === 'running' ? 'ok' : 'bad'}>{c.state ?? 'unknown'}</Pill></Td><Td>{c.status ?? '-'}</Td></tr>
          ))}
        </Table>
      )}
    </section>
  );
}

function Ai({ ai }: { ai: AdminSystem['ai'] }) {
  const rpd = typeof ai?.limits?.rpd === 'number' ? ai.limits.rpd : 500;
  // Two slots per key, one per model: fold to a row per key, and show each model's requests against the daily cap.
  const keys = new Map<string, { models: { model: string; requests: number }[]; inT: number; outT: number; r429: number; jobs: number; requests: number }>();
  for (const s of arr(ai?.slots)) {
    const k = keys.get(s.key ?? '?') ?? { models: [], inT: 0, outT: 0, r429: 0, jobs: 0, requests: 0 };
    k.models.push({ model: s.model ?? '?', requests: s.requests ?? 0 });
    k.inT += s.in_tokens ?? 0; k.outT += s.out_tokens ?? 0; k.r429 += s.r429 ?? 0; k.jobs += s.jobs ?? 0; k.requests += s.requests ?? 0;
    keys.set(s.key ?? '?', k);
  }
  const rows = [...keys.entries()];
  const sum = (f: (k: (typeof rows)[number][1]) => number) => rows.reduce((a, [, k]) => a + f(k), 0);
  const total = { requests: sum((k) => k.requests), inT: sum((k) => k.inT), outT: sum((k) => k.outT), r429: sum((k) => k.r429), jobs: sum((k) => k.jobs) };
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">AI usage{ai?.day ? ` (${ai.day})` : ''}</h2>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">No AI usage recorded today.</p> : (
        <Table head={['Key', 'Requests (per model, of daily cap)', 'In tokens', 'Out tokens', '429s', 'Jobs', 'Jobs / request']}>
          {rows.map(([key, k]) => (
            <tr key={key}>
              <Td>{key}</Td>
              <Td>{k.models.map((m) => <span key={m.model} className="mr-3 tabular-nums"><span className="text-muted-foreground">{m.model}</span> {num(m.requests)}/{rpd}</span>)}</Td>
              <Td className="tabular-nums">{num(k.inT)}</Td><Td className="tabular-nums">{num(k.outT)}</Td>
              <Td className="tabular-nums">{k.r429 > 0 ? <Pill tone="warn">{num(k.r429)}</Pill> : 0}</Td>
              <Td className="tabular-nums">{num(k.jobs)}</Td><Td className="tabular-nums">{k.requests ? fix(k.jobs / k.requests, 1) : '-'}</Td>
            </tr>
          ))}
          <tr className="bg-muted/50 font-medium">
            <Td>Total</Td><Td className="tabular-nums">{num(total.requests)}</Td><Td className="tabular-nums">{num(total.inT)}</Td><Td className="tabular-nums">{num(total.outT)}</Td>
            <Td className="tabular-nums">{num(total.r429)}</Td><Td className="tabular-nums">{num(total.jobs)}</Td><Td className="tabular-nums">{total.requests ? fix(total.jobs / total.requests, 1) : '-'}</Td>
          </tr>
        </Table>
      )}
      {ai?.updatedAt && <p className="text-xs text-muted-foreground">Counters updated {ago(ai.updatedAt)}.</p>}
    </section>
  );
}

function Pipeline({ p }: { p: AdminSystem['pipeline'] }) {
  const stages = arr(p?.stages);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Pipeline</h2>
      {stages.length === 0 ? <p className="text-sm text-muted-foreground">No stage data.</p> : (
        <Table head={['Stage', 'Last finished', 'Result', 'Note']}>
          {stages.map((s, i) => (
            <tr key={i}>
              <Td>{s.stage ?? '-'}</Td><Td>{s.finished_at ? ago(s.finished_at) : s.started_at ? `running since ${ago(s.started_at)}` : '-'}</Td>
              <Td>{s.ok === undefined || s.ok === null ? <Pill>n/a</Pill> : <Pill tone={s.ok ? 'ok' : 'bad'}>{s.ok ? 'ok' : 'failed'}</Pill>}</Td>
              <Td className="max-w-xl truncate !whitespace-normal">{typeof s.note === 'string' ? s.note : ''}</Td>
            </tr>
          ))}
        </Table>
      )}
    </section>
  );
}

function Supervisor({ s }: { s: AdminSystem['supervisor'] }) {
  if (!s) return null;
  const actions = arr(s.actions).slice(0, 15);
  const notes = arr(s.notes).filter((n): n is string => typeof n === 'string');
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold">Supervisor {s.paused ? <Pill tone="warn">paused</Pill> : <Pill tone="ok">running</Pill>}</h2>
      {s.at && <p className="text-xs text-muted-foreground">Last check {when(s.at)}</p>}
      {notes.length > 0 && <ul className="list-disc pl-5 text-sm">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      {actions.length > 0 && (
        <Table head={['When', 'Action']}>
          {actions.map((a, i) => <tr key={i}><Td>{a.at ? when(a.at) : '-'}</Td><Td className="!whitespace-normal">{a.what ?? '-'}</Td></tr>)}
        </Table>
      )}
    </section>
  );
}
