import { addEvaluations, getEvaluationsStore, useEvaluationsStore } from './profileStorage';

/** One AI verdict per posting, kept in the account. Mirrors the extension's JobEvaluation plus when it was made. */
export interface JobEvaluation {
  id: string;
  score: number;
  verdict: 'PASS' | 'MARGINAL' | 'FAIL';
  reason: string;
  matches: string[];
  gaps: string[];
  evaluatedAt: string;
  model?: string;
}

/** The account's scores (GET /v1/scores), read from the account store (src/lib/profileStorage.ts). */
export const getEvaluations = (): Record<string, JobEvaluation> => getEvaluationsStore();
/** Scores POST /v1/ai/evaluate just stored in the account. */
export const saveEvaluations = (list: JobEvaluation[]) => addEvaluations(list);
export const useEvaluations = (): Record<string, JobEvaluation> => useEvaluationsStore();

/** Evaluations are stored on the extension's 0–5; every screen shows 0–100 with a verdict label. */
export const score100 = (e: Pick<JobEvaluation, 'score'>) => Math.round(e.score * 20);
/** One verdict rule for scores the model did not label itself (server matches, the local backend). */
export const verdictFor = (score: number): JobEvaluation['verdict'] => (score >= 75 ? 'PASS' : score >= 55 ? 'MARGINAL' : 'FAIL');

/** A server match (score 0–100) in the stored 0–5 shape. */
export function fromServerMatch(m: { job: { id: string }; score: number; reason: string; scored_at: string; verdict?: JobEvaluation['verdict']; matches?: string[]; gaps?: string[] }): JobEvaluation {
  return {
    id: m.job.id,
    score: m.score / 20,
    verdict: m.verdict ?? verdictFor(m.score),
    reason: m.reason,
    matches: m.matches ?? [],
    gaps: m.gaps ?? [],
    evaluatedAt: m.scored_at,
  };
}

export const VERDICT_LABEL: Record<JobEvaluation['verdict'], string> = { PASS: 'Apply', MARGINAL: 'Maybe', FAIL: 'Skip' };
export const VERDICT_PILL: Record<JobEvaluation['verdict'], string> = { PASS: 'bg-tint-green', MARGINAL: 'bg-tint-yellow', FAIL: 'bg-muted text-muted-foreground' };

export const AI_REVIEWED_LABEL = 'AI reviewed';
export const AI_REVIEWED_TITLE = 'AI reviewed: read against the full job description and your resume, uses a credit';

