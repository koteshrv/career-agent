import { Sparkles } from 'lucide-react';
import { Button } from './ui/button';
import type { Job } from '../lib/api';
import { BATCH, startRun, useEvaluationRun } from '../lib/evaluationRun';
import { getEvaluations } from '../lib/evaluations';
import { BETA_FREE } from '../lib/beta';
import { useCreditWeights } from '../lib/saas/hooks';
import { SampleResumeWarning } from './SampleResumeWarning';

/** Shown while postings are ticked: count, select-all, clear, and one batch AI review of the ticked ones (already reviewed ones are skipped). */
export function BulkEvaluateBar({ picked, page, onPick, onClear }: { picked: Job[]; page: Job[]; onPick: (jobs: Job[]) => void; onClear: () => void }) {
  const run = useEvaluationRun();
  const weights = useCreditWeights();
  const busy = run.phase === 'collecting' || run.phase === 'evaluating';
  const done = getEvaluations();
  const todo = picked.filter((j) => !done[j.id]);
  // Scored 20 at a time while credits last: each full or partial batch is a flat bulk charge (a lone job is a single review).
  const batches = Math.ceil(todo.length / BATCH), lone = todo.length % BATCH === 1;
  const cost = (lone ? batches - 1 : batches) * weights.evaluate_bulk + (lone ? weights.evaluate : 0);
  return (
    <div className="border-b border-border bg-muted/50">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-1.5 text-sm sm:flex-nowrap">
      <span className="whitespace-nowrap text-foreground" aria-live="polite">{picked.length} selected</span>
      <button type="button" className="whitespace-nowrap text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => onPick(page)}>Select all</button>
      <button type="button" className="whitespace-nowrap text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={onClear}>Clear</button>
      <Button size="sm" variant="secondary" className="ml-auto shrink-0" loading={busy} disabled={!todo.length || busy}
        title={`Reads ${todo.length} postings against your profile${BETA_FREE ? '' : ` for ${cost} credits`}`}
        onClick={() => void startRun(new URLSearchParams(), todo.length, todo, () => true).then(onClear)}>
        <Sparkles className="size-3.5" aria-hidden="true" />Evaluate
        {!BETA_FREE && <span className="text-xs text-muted-foreground">· {cost} credits</span>}
      </Button>
    </div>
    <SampleResumeWarning className="px-3 pb-2" />
    </div>
  );
}
