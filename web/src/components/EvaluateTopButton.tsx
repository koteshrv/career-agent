import { useMemo } from 'react';
import { Sparkles } from 'lucide-react';
import { Button } from './ui/button';
import type { Job } from '../lib/api';
import { BATCH, startRun, useEvaluationRun } from '../lib/evaluationRun';
import { getEvaluations } from '../lib/evaluations';
import { CREDIT_WEIGHTS } from '../lib/saas/limits';

/** One AI review of the best not-yet-reviewed postings on the list (up to 20 in a single request, flat credit cost). */
export function EvaluateTopButton({ jobs, cost = CREDIT_WEIGHTS.evaluate_bulk }: { jobs: Job[]; cost?: number }) {
  const run = useEvaluationRun();
  const busy = run.phase === 'collecting' || run.phase === 'evaluating';
  const todo = useMemo(() => {
    const done = getEvaluations();
    return jobs.filter((j) => !done[j.id]).slice(0, BATCH);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read the store after a run finishes
  }, [jobs, run.phase, run.scored]);
  if (!todo.length && !busy && !run.failure) return null;
  const label = busy ? `Reviewing ${todo.length || run.target}…` : `AI review top ${todo.length}`;
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="secondary" loading={busy} disabled={!todo.length}
        title={`Reads ${todo.length} postings against your profile for ${cost} credits`}
        onClick={() => void startRun(new URLSearchParams(), todo.length, todo, () => true)}>
        <Sparkles className="size-3.5" aria-hidden="true" />{label}
        <span className="text-xs text-muted-foreground">{cost} credits</span>
      </Button>
      {run.phase === 'done' && run.failure && <span role="alert" className="text-xs text-destructive">{run.failure}</span>}
    </span>
  );
}
