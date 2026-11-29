import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { ACTIVITY_TYPES, adminActivity, jobUrl, type ActivityItem, type AdminActivity as Page } from './api';
import { Err, Time, errText } from './AdminKit';

const LABEL: Record<string, string> = { signin: 'Sign-ins', resume: 'Resumes', ai: 'AI', draft: 'Drafts', pipeline: 'Pipeline', payment: 'Payments', referral: 'Referral', email: 'Email', report: 'Reports', admin: 'Admin', event: 'Events' };
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const detail = (i: ActivityItem) => {
  const m = i.meta;
  switch (i.type) {
    case 'ai': return `${m.credits} credit${m.credits === 1 ? '' : 's'} · ${m.ok ? 'ok' : `failed (${m.status})`}`;
    case 'pipeline': return [m.company && m.job ? `${m.company}, ${m.job}` : null, m.source].filter(Boolean).join(' · ');
    case 'payment': return [m.provider, m.amount != null ? `${m.currency} ${m.amount}` : m.plan, m.status].filter(Boolean).join(' · ');
    case 'signin': return String(m.browser ?? '');
    case 'resume': return `${String(m.type ?? '')}${m.primary ? ' · primary' : ''}`;
    case 'referral': return `code ${m.code}${m.reward ? ` · ${m.reward}` : ''}`;
    case 'email': return [m.status, m.clicked_at ? 'clicked' : null, m.opened_at ? `opened ${new Date(String(m.opened_at)).toLocaleString()}` : 'not opened'].filter(Boolean).join(' · ');
    case 'report': return `${m.status}`;
    case 'admin': { const d = (m.detail ?? {}) as Record<string, unknown>; return [`by ${String(m.by).split('@')[0]}`, ...['plan', 'days', 'amount', 'reason'].filter((k) => d[k] != null).map((k) => `${k} ${d[k]}`)].join(' · '); }
    default: return '';
  }
};

/** A user's activity, newest first, grouped by day. Metadata only: the API never returns resume text, drafts or email bodies. */
export function Activity({ userId, initialTypes = [] }: { userId: string; initialTypes?: string[] }) {
  const [types, setTypes] = useState<string[]>(initialTypes);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [pipeline, setPipeline] = useState<Page['pipeline']>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async (before?: string) => {
    setBusy(true); setError(null);
    try {
      const p = await adminActivity(userId, types, before);
      setItems((cur) => (before ? [...cur, ...p.items] : p.items));
      setNext(p.next);
      if (!before) setPipeline(p.pipeline);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [userId, types.join(',')]);

  const toggle = (t: string) => setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  const pipe = Object.entries(pipeline ?? {});
  const groups: [string, ActivityItem[]][] = [];
  for (const i of items) {
    const d = day(i.at);
    if (groups.at(-1)?.[0] === d) groups.at(-1)![1].push(i); else groups.push([d, [i]]);
  }
  return (
    <section aria-label="Activity">
      {pipe.length > 0 && (
        <p className="mb-2 text-xs text-muted-foreground tabular-nums">
          Pipeline: {pipe.map(([s, v]) => `${v.count} ${s.toLowerCase()}${v.extension ? ` (${v.extension} via extension)` : ''}`).join(' · ')}
        </p>
      )}
      <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Filter activity">
        {ACTIVITY_TYPES.map((t) => (
          <button key={t} type="button" aria-pressed={types.includes(t)} onClick={() => toggle(t)}
            className={`h-7 cursor-pointer rounded-full border px-2.5 text-xs font-medium transition-colors ${types.includes(t) ? 'border-foreground bg-foreground text-background' : 'border-border-strong text-muted-foreground hover:text-foreground'}`}>
            {LABEL[t]}
          </button>
        ))}
        {types.length > 0 && <button type="button" className="h-7 cursor-pointer px-2 text-xs text-muted-foreground underline underline-offset-4" onClick={() => setTypes([])}>All</button>}
      </div>
      <Err>{error}</Err>
      <div className="rounded-md border border-border">
        {groups.map(([d, list]) => (
          <div key={d}>
            <h4 className="sticky top-0 border-b border-border bg-muted px-3 py-1 text-xs font-medium text-muted-foreground">{d}</h4>
            <ul className="divide-y divide-border">
              {list.map((i) => (
                <li key={i.k} className="flex items-baseline gap-3 px-3 py-1.5">
                  <span className="w-16 shrink-0 text-xs text-muted-foreground"><Time at={i.at} /></span>
                  <span className="min-w-0 flex-1 break-words">{typeof i.meta?.job_id === 'string' ? <a href={jobUrl(i.meta.job_id)} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">{i.title}</a> : <span className="text-foreground">{i.title}</span>}{detail(i) && <span className="text-muted-foreground"> · {detail(i)}</span>}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {busy && items.length === 0 && <p role="status" className="p-3 text-muted-foreground">Loading activity…</p>}
        {!busy && !error && items.length === 0 && <p className="p-3 text-muted-foreground">{types.length ? 'Nothing of this kind.' : 'No activity yet.'}</p>}
      </div>
      {next && <Button className="mt-2" size="sm" loading={busy} onClick={() => load(next)}>Load older</Button>}
    </section>
  );
}
