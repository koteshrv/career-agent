import React from 'react';
import { JobDetails } from '../types';
import { scorePage, aiStatus, PageScore } from '../lib/ai-client';
import { BridgeError } from '../lib/messages';

const VERDICT = { PASS: { label: 'Good fit', tone: 'good' }, MARGINAL: { label: 'Partial fit', tone: 'partial' }, FAIL: { label: 'Weak fit', tone: 'weak' } } as const;

// Scores by job, kept while the panel is open: switching tabs or scanning again shows the same result without a request.
const seen = new Map<string, PageScore>();
const keyOf = (p: { url: string; title: string; company: string }) => `${p.url}|${p.title}|${p.company}`;

/** Your fit with this job: a score the account already holds shows free; otherwise the user may spend 0.5 credit to score it. */
export const FitCard: React.FC<{ job: JobDetails }> = ({ job }) => {
  const [score, setScore] = React.useState<PageScore | null>(null);
  const [canScore, setCanScore] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const page = React.useMemo(() => (job.description && job.description.length >= 200 ? { url: job.url, title: job.title, company: job.company, location: job.location || undefined, description: job.description } : null), [job]);

  React.useEffect(() => {
    const hit = page && seen.get(keyOf(page));
    if (hit) { setScore(hit); setCanScore(false); setErr(null); setNote(null); return; }
    setScore(null); setCanScore(false); setErr(null); setNote(null);
    if (!page) return;
    let live = true;
    (async () => {
      try {
        const st = await aiStatus();
        if (!st.ai) { if (live) setNote(st.connected ? 'AI scoring is not available right now.' : 'Sign in to see how well you fit this job.'); return; }
        const r = await scorePage(page, true);
        if (!live) return;
        if (r.found) { seen.set(keyOf(page), r); setScore(r); } else setCanScore(true);
      } catch {} // signed out or offline: the rest of the panel still works
    })();
    return () => { live = false; };
  }, [page]);

  const run = async () => {
    if (!page) return;
    setBusy(true); setErr(null);
    try { const r = await scorePage(page, false); if (r.found) { seen.set(keyOf(page), r); setScore(r); setCanScore(false); } }
    catch (e) { setErr(e instanceof BridgeError ? e.message : 'Could not score this job. Try again.'); }
    setBusy(false);
  };

  if (score?.found && score.result) {
    const { score: pct, verdict, reason, gaps, matches } = score.result;
    const v = VERDICT[verdict];
    const p = Math.max(0, Math.min(100, pct));
    const chips = (items: string[], cls: string) => items.map((t) => <li key={t} className={`rounded-full px-2 py-0.5 text-[11px] leading-tight ${cls}`}>{t}</li>);
    return (
      <section className={`ca-fit ca-fit-${v.tone} rounded-lg border border-border bg-card p-3.5`} style={{ ['--pct' as string]: `${p}%` }} aria-label="Your fit with this job">
        <div className="flex items-center gap-3.5">
          <svg viewBox="0 0 36 36" className="size-14 shrink-0 -rotate-90" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pct}% fit`}>
            <circle cx="18" cy="18" r="15.5" fill="none" strokeWidth="3.5" className="stroke-muted" />
            <circle cx="18" cy="18" r="15.5" fill="none" strokeWidth="3.5" strokeLinecap="round" pathLength={100} strokeDasharray={`${p} 100`} className="ca-ring" />
          </svg>
          <div className="min-w-0">
            <div className="text-[22px] font-semibold leading-none tabular-nums">{pct}%</div>
            <span className="ca-fit-chip mt-1.5 inline-block rounded-full px-2.5 py-0.5 text-[12px] font-semibold">{v.label}</span>
          </div>
          <span className="ml-auto self-start text-[10.5px] text-muted-foreground">{score.cached ? 'Already scored' : 'Just scored'}</span>
        </div>
        <p className="mt-3 text-[12px] leading-snug text-foreground/80">{reason}</p>
        {matches?.length > 0 && (<><h3 className="mt-3 text-[11px] font-medium text-muted-foreground">You have</h3><ul className="mt-1 flex flex-wrap gap-1">{chips(matches.slice(0, 8), 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300')}</ul></>)}
        {gaps?.length > 0 && (<><h3 className="mt-3 text-[11px] font-medium text-muted-foreground">Missing</h3><ul className="mt-1 flex flex-wrap gap-1">{chips(gaps.slice(0, 8), 'bg-amber-500/14 text-amber-800 dark:text-amber-300')}</ul></>)}
      </section>
    );
  }
  if (note) return <p className="px-0.5 text-[11px] text-muted-foreground">{note}</p>;
  if (!canScore) return null;
  return (
    <button type="button" onClick={run} disabled={busy} className="flex h-9 w-full cursor-pointer items-center justify-between rounded-lg border border-dashed border-input px-3.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-progress">
      <span>{busy ? 'Scoring this job' : 'See how well you fit'}</span>
      <span className="text-[11px]">0.5 credits</span>
      {err && <span role="alert" className="sr-only">{err}</span>}
    </button>
  );
};
