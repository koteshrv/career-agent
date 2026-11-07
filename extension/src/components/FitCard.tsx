import React from 'react';
import { JobDetails } from '../types';
import { scorePage, aiStatus, PageScore } from '../lib/ai-client';
import { BridgeError } from '../lib/messages';

const VERDICT = { PASS: { label: 'Good fit', tone: 'good' }, MARGINAL: { label: 'Partial fit', tone: 'partial' }, FAIL: { label: 'Weak fit', tone: 'weak' } } as const;

/** Your fit with this job: a score the account already holds shows free; otherwise the user may spend 0.5 credit to score it. */
export const FitCard: React.FC<{ job: JobDetails }> = ({ job }) => {
  const [score, setScore] = React.useState<PageScore | null>(null);
  const [canScore, setCanScore] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const page = React.useMemo(() => (job.description && job.description.length >= 200 ? { url: job.url, title: job.title, company: job.company, location: job.location || undefined, description: job.description } : null), [job]);

  React.useEffect(() => {
    setScore(null); setCanScore(false); setErr(null); setNote(null);
    if (!page) return;
    let live = true;
    (async () => {
      try {
        const st = await aiStatus();
        if (!st.ai) { if (live) setNote(st.connected ? 'AI scoring is not available right now.' : 'Sign in to see how well you fit this job.'); return; }
        const r = await scorePage(page, true);
        if (!live) return;
        if (r.found) setScore(r); else setCanScore(true);
      } catch {} // signed out or offline: the rest of the panel still works
    })();
    return () => { live = false; };
  }, [page]);

  const run = async () => {
    if (!page) return;
    setBusy(true); setErr(null);
    try { const r = await scorePage(page, false); if (r.found) { setScore(r); setCanScore(false); } }
    catch (e) { setErr(e instanceof BridgeError ? e.message : 'Could not score this job. Try again.'); }
    setBusy(false);
  };

  if (score?.found && score.result) {
    const { score: pct, verdict, reason, gaps } = score.result;
    const v = VERDICT[verdict];
    return (
      <section className={`ca-fit ca-fit-${v.tone} rounded-lg border border-border bg-card p-3.5`} style={{ ['--pct' as string]: `${Math.max(0, Math.min(100, pct))}%` }} aria-label="Your fit with this job">
        <div className="flex items-baseline justify-between">
          <span className="text-[11px] text-muted-foreground">{score.cached ? 'Your fit, already scored' : 'Your fit'}</span>
          <span className="ca-fit-chip rounded-full px-2.5 py-0.5 text-[12px] font-semibold">{pct}% · {v.label}</span>
        </div>
        <div className="ca-meter my-2.5" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i /></div>
        <p className="text-[11.5px] leading-snug text-muted-foreground">
          {reason}{gaps.length > 0 && <> Missing: {gaps.slice(0, 3).join(', ')}.</>}
        </p>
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
