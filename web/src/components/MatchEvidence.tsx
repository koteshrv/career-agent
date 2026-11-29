import { useState } from 'react';
import { Loader2, ListChecks } from 'lucide-react';
import { Button } from './ui/button';
import { cn } from '../lib/utils';
import { UpgradeGate } from './billing/UpgradeGate';
import { aiError, matchEvidence } from '../lib/saas/ai';
import { ApiError, type MatchEvidenceResult } from '../lib/saas/client';
import { UpgradeDialog } from './billing/UpgradeDialog';
import { useCreditWeights } from '../lib/saas/hooks';
import { credits as fmtCredits } from '../lib/saas/limits';
import { BETA_FREE } from '../lib/beta';
import { atsLine, evidenceTotals, sortEvidence, STATUS_LABEL } from '../lib/matchEvidence';
import type { CandidateProfile } from '../types/profile';
import type { TailoredResume } from '../lib/tailoredResume';

const TONE = { met: 'bg-tint-green', partial: 'bg-tint-yellow', missing: 'bg-tint-pink' } as const;

/**
 * "Check the match": every requirement of the posting against the chosen resume, with the resume's own words as
 * evidence, the ATS keyword match, and the gaps. 0.5 credit, and nothing is stored.
 */
export function MatchEvidence({ job, profile, resumeId, base }: {
  job: { title: string; company: string; description: string }; profile: CandidateProfile; resumeId?: string; base?: TailoredResume;
}) {
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<MatchEvidenceResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const cost = useCreditWeights().evaluate;
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setOut(await matchEvidence({ job: { ...job, description: job.description.slice(0, 8000) }, profile, resumeId, base }));
    } catch (e) {
      const { message, upgrade } = aiError(e);
      if (upgrade) setUpgradeOpen(true);
      else setError(e instanceof ApiError && e.status === 404 && !e.code ? 'Match check is not available yet.' : message);
    } finally {
      setBusy(false);
    }
  };
  const totals = out ? evidenceTotals(out.requirements) : null;
  return (
    <section className="space-y-3 rounded-md border border-border p-3" aria-label="Match check">
      <UpgradeDialog open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Check the match</h3>
          <p className="text-xs text-muted-foreground">Each requirement against your resume, with your own words as proof.</p>
        </div>
        <UpgradeGate feature="ai_evaluate">
          <Button type="button" size="sm" onClick={run} disabled={busy || !job.description.trim()}>
            {busy ? <Loader2 className="animate-spin" /> : <ListChecks />}
            {busy ? 'Checking' : BETA_FREE ? 'Check' : `Check · ${fmtCredits(cost)} credit${cost === 1 ? '' : 's'}`}
          </Button>
        </UpgradeGate>
      </div>
      {error && <p role="alert" className="rounded-sm border border-destructive/30 bg-destructive/10 p-2 text-sm text-destructive">{error}</p>}
      {out && totals && (
        <div className="space-y-3 text-sm">
          <p className="text-foreground">
            {totals.met} met, {totals.partial} partly, {totals.missing} missing{totals.mustMissing ? ` (${totals.mustMissing} must-have)` : ''}.
            {' '}{atsLine(out.ats.score)}
          </p>
          <ul className="space-y-1.5">
            {sortEvidence(out.requirements).map((r, i) => (
              <li key={i} className="rounded-sm border border-border p-2">
                <p className="flex flex-wrap items-center gap-1.5">
                  <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium text-foreground', TONE[r.status])}>{STATUS_LABEL[r.status]}</span>
                  <span className="text-foreground">{r.requirement}</span>
                  {r.importance === 'nice' && <span className="text-xs text-muted-foreground">nice to have</span>}
                </p>
                {r.evidence && <blockquote className="mt-1 border-l-2 border-border pl-2 text-xs text-muted-foreground">{r.evidence}</blockquote>}
              </li>
            ))}
          </ul>
          {(out.gaps.missing_keywords.length > 0 || out.gaps.missing_must.length > 0) && (
            <div className="text-xs text-muted-foreground">
              {out.gaps.missing_keywords.length > 0 && <p><span className="font-medium text-foreground">Skills in the posting, not on your resume:</span> {out.gaps.missing_keywords.join(', ')}. Add one only if it is true.</p>}
              {out.gaps.missing_must.length > 0 && <p className="mt-1"><span className="font-medium text-foreground">Must-haves with no evidence:</span> {out.gaps.missing_must.join('; ')}.</p>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
