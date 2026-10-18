import { useEffect, useState } from 'react';

/** One AI verdict per posting, kept in this browser. Mirrors the extension's JobEvaluation plus when it was made. */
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

const KEY = 'careeragent_evaluations';
const EVENT = 'careeragent_evaluations_updated';

export function getEvaluations(): Record<string, JobEvaluation> {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {
    return {};
  }
}

export function saveEvaluations(list: JobEvaluation[]) {
  const all = getEvaluations();
  for (const e of list) all[e.id] = e;
  localStorage.setItem(KEY, JSON.stringify(all));
  window.dispatchEvent(new Event(EVENT));
}

export function clearEvaluations() {
  localStorage.removeItem(KEY);
  window.dispatchEvent(new Event(EVENT));
}

export function useEvaluations(): Record<string, JobEvaluation> {
  const [all, setAll] = useState(getEvaluations);
  useEffect(() => {
    const update = () => setAll(getEvaluations());
    window.addEventListener(EVENT, update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(EVENT, update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return all;
}

/**
 * Self-hosted: the backend's content filter keeps an excluded posting with match_reason "Excluded: x"
 * (older backends: "Excluded by JD content filter (dealbreaker 'x' ...)"). The term, '' when it names none, null when not excluded.
 */
export function excludedTerm(job: { match_reason?: string | null }): string | null {
  const reason = job.match_reason || '';
  if (!/^excluded\b/i.test(reason)) return null;
  return reason.match(/^excluded:\s*(.+)$/i)?.[1].trim() ?? reason.match(/'([^']+)'/)?.[1] ?? '';
}

/**
 * Self-hosted: the verdict lives on the job row in the local DB (match_score 0-100,
 * written by /api/jobs/bulk-evaluate), so there is no copy in this browser to read.
 */
export function serverEvaluation(job: {
  id: string;
  match_score?: number | null;
  match_reason?: string | null;
  created_at?: string;
  updated_at?: string | null;
}): JobEvaluation | undefined {
  const score = job.match_score;
  if (score === null || score === undefined) return undefined;
  return {
    id: job.id,
    score: score / 20,
    verdict: verdictFor(score),
    reason: job.match_reason || '',
    matches: [],
    gaps: [],
    evaluatedAt: job.updated_at || job.created_at || new Date().toISOString(),
  };
}

/** Evaluations are stored on the extension's 0–5; every screen shows 0–100 with a verdict label. */
export const score100 = (e: Pick<JobEvaluation, 'score'>) => Math.round(e.score * 20);
/** One verdict rule for scores the model did not label itself (server matches, the local backend). */
export const verdictFor = (score: number): JobEvaluation['verdict'] => (score >= 75 ? 'PASS' : score >= 55 ? 'MARGINAL' : 'FAIL');

/** A server match (score 0–100) in the stored 0–5 shape. */
export function fromServerMatch(m: { job: { id: string }; score: number; reason: string; scored_at: string }): JobEvaluation {
  return {
    id: m.job.id,
    score: m.score / 20,
    verdict: verdictFor(m.score),
    reason: m.reason,
    matches: [],
    gaps: [],
    evaluatedAt: m.scored_at,
  };
}

export const VERDICT_LABEL: Record<JobEvaluation['verdict'], string> = { PASS: 'Apply', MARGINAL: 'Maybe', FAIL: 'Skip' };
export const VERDICT_PILL: Record<JobEvaluation['verdict'], string> = { PASS: 'bg-tint-green', MARGINAL: 'bg-tint-yellow', FAIL: 'bg-muted text-muted-foreground' };
