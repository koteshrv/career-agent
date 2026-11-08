import React from 'react';
import { JobDetails } from '../types';
import { scorePage, aiStatus, PageScore } from '../lib/ai-client';
import { BridgeError } from '../lib/messages';
import { Sparkles, Check } from 'lucide-react';
import { Mark } from './Logo';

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

  const now = React.useRef('');
  now.current = page ? keyOf(page) : '';
  const run = async () => {
    if (!page) return;
    const k = keyOf(page);
    setBusy(true); setErr(null);
    try { const r = await scorePage(page, false); if (r.found) { seen.set(k, r); if (now.current === k) { setScore(r); setCanScore(false); } } }
    catch (e) { if (now.current === k) setErr(e instanceof BridgeError ? e.message : 'Could not score this job. Try again.'); }
    if (now.current === k) setBusy(false);
  };

  if (score?.found && score.result) {
    const { score: pct, verdict, reason, gaps, matches } = score.result;
    const v = VERDICT[verdict];
    return (
      <section className={`ca-fit ca-fit-${v.tone} ca-fit-card rounded-lg border border-border p-3.5`} aria-label="AI evaluation">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-lg font-medium tabular-nums">{pct}<span className="text-sm text-muted-foreground">/100</span></span>
          <span className="text-sm font-medium">{v.label}</span>
          <span className="text-[11px] text-muted-foreground">AI triage against your profile{score.cached ? ' · already scored' : ''}</span>
        </div>
        <div className="ca-meter mt-2" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pct} out of 100`}><i style={{ ['--pct' as string]: `${Math.max(0, Math.min(100, pct))}%` }} /></div>
        <p className="mt-2 text-[13px] leading-snug">{reason}</p>
        {(matches?.length > 0 || gaps?.length > 0) && (
          <dl className="mt-2 space-y-1 text-[13px] leading-snug">
            {matches?.length > 0 && <div><dt className="text-[11px] text-muted-foreground">You bring</dt><dd>{matches.join(' · ')}</dd></div>}
            {gaps?.length > 0 && <div><dt className="text-[11px] text-muted-foreground">They also want</dt><dd>{gaps.join(' · ')}</dd></div>}
          </dl>
        )}
      </section>
    );
  }
  if (note) return <p className="px-0.5 text-[11px] text-muted-foreground">{note}</p>;
  if (!canScore && !busy) return null;
  // Same shape as the dashboard: placeholder lines with the action over them; the steps replace the lines while it scores.
  return (
    <section aria-label="AI evaluation" className="relative overflow-hidden rounded-lg border border-border bg-card">
      <div className="p-3.5 pb-16">
        {busy ? <Working /> : (
          <div aria-hidden="true" className="space-y-2"><div className="h-4 w-1/3 rounded-sm bg-muted" /><div className="h-3 w-full rounded-sm bg-muted" /><div className="h-3 w-3/4 rounded-sm bg-muted" /></div>
        )}
      </div>
      {!busy && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/20 p-3 text-center backdrop-blur-[1px]">
          <button type="button" onClick={run} className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-primary px-3.5 text-[13px] font-medium text-primary-foreground shadow-lg transition-opacity hover:opacity-90">
            <Sparkles className="size-4" />Evaluate with AI
          </button>
          <span className="rounded-sm border border-border bg-background/90 px-2 py-0.5 text-[11px] font-medium shadow-sm">0.5 AI credits</span>
          {err && <span role="alert" className="text-[11px] text-destructive">{err}</span>}
        </div>
      )}
    </section>
  );
};

const WORK = ['Reading the posting', 'Comparing it with your resume', 'Scoring the fit'];
function Working() {
  const [at, setAt] = React.useState(0);
  const [secs, setSecs] = React.useState(0);
  React.useEffect(() => {
    const a = setInterval(() => setAt((n) => Math.min(n + 1, WORK.length - 1)), 4500);
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => { clearInterval(a); clearInterval(t); };
  }, []);
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-3">
      <div className="flex items-center gap-2.5">
        <Mark size={20} busy />
        <p className="ca-sweep-text text-[13px] font-medium">{WORK[at]}</p>
        <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">{secs}s · usually 5-15 s</span>
      </div>
      <ol className="space-y-1 border-l border-border pl-3.5 text-[13px]">
        {WORK.map((w, i) => (
          <li key={w} className={`flex items-center gap-2 ${i < at ? 'text-muted-foreground' : i === at ? '' : 'text-muted-foreground/50'}`}>
            {i < at ? <Check className="size-3.5 text-emerald-600" aria-hidden="true" /> : <span aria-hidden="true" className={`size-1.5 rounded-full bg-current ${i === at ? 'ca-now' : ''}`} />}{w}
          </li>
        ))}
      </ol>
      <div aria-hidden="true" className="space-y-2 pt-1">{['w-2/3', 'w-full', 'w-5/6'].map((w) => <div key={w} className={`ca-shimmer h-3 rounded-sm bg-muted ${w}`} />)}</div>
    </div>
  );
}
