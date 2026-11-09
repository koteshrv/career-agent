/** Pure helpers for the one-score display and the For you filter mapping. No imports, so scripts/matchEstimate.test.ts runs it in node. */
export type MatchLabel = 'strong' | 'good' | 'fair' | 'low';
export interface Estimate {
  match?: number;
  match_label?: MatchLabel;
  skills_have?: string[];
  skills_missing?: string[];
  skills_matched?: number | null;
  skills_total?: number;
  score?: number | null;
  verdict?: 'PASS' | 'MARGINAL' | 'FAIL' | null;
}

export const ESTIMATED_MATCH_LABEL = 'Estimated match';
export const ESTIMATED_TITLE = 'Estimated: computed from skills, target roles and experience for every job, not read by AI';

const WORD: Record<MatchLabel, string> = { strong: 'Strong match', good: 'Good match', fair: 'Fair match', low: 'Low match' };
export const clamp = (n: number) => Math.round(Math.min(100, Math.max(0, n)));

/** The server's label, else one derived from the number (an API that sends only `match`). */
export function labelOf(match: number, label?: MatchLabel): MatchLabel {
  if (label && label in WORD) return label;
  return match >= 75 ? 'strong' : match >= 55 ? 'good' : match >= 35 ? 'fair' : 'low';
}

/** "Estimated match · 68", or null when the API sent no number. */
export function estimateText(e: Pick<Estimate, 'match' | 'match_label'>): string | null {
  return typeof e.match === 'number' ? `${ESTIMATED_MATCH_LABEL} · ${clamp(e.match)}` : null;
}

/** "est. 74", or null when the API sent no number. */
export function mutedEstimateText(e?: Pick<Estimate, 'match'> | null): string | null {
  return typeof e?.match === 'number' ? `est. ${clamp(e.match)}` : null;
}


export const TINT = { strong: 'bg-tint-green', good: 'bg-tint-green', fair: 'bg-tint-yellow', low: 'bg-muted' } as const;

/** "You have: Python, FastAPI" (at most `max` names; all when omitted), null when empty or unknown. */
export function haveLine(have?: string[], max?: number): string | null {
  return have?.length ? `You have: ${have.slice(0, max).join(', ')}` : null;
}
export function missingLine(missing?: string[], max?: number): string | null {
  return missing?.length ? `Missing: ${missing.slice(0, max).join(', ')}` : null;
}
/** The one short row line: "You have: A, B, C · Missing: D, E". */
export function rowSkills(e: Pick<Estimate, 'skills_have' | 'skills_missing'>): string | null {
  return [haveLine(e.skills_have, 3), missingLine(e.skills_missing, 2)].filter(Boolean).join(' · ') || null;
}
/** Does the user's skill list contain this job chip (case-insensitive)? */
export const hasSkill = (have: string[] | undefined, name: string) => Boolean(have?.some((s) => s.trim().toLowerCase() === name.trim().toLowerCase()));

export interface ForYouFilters { q?: string; company?: string; country?: string; workplace?: string; date?: string; below_min?: number }
const DAYS: Record<string, number> = { '24h': 1, week: 7, month: 30 };
/** The toolbar's filters as GET /v1/matches/candidates params; empty ones are left out. */
export function candidateParams(f: ForYouFilters, limit: number, offset: number): string {
  const p = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (f.q?.trim()) p.set('q', f.q.trim());
  if (f.company) p.set('company', f.company);
  if (f.country) p.set('country', f.country);
  if (f.workplace) p.set('workplace_type', f.workplace);
  if (f.date && DAYS[f.date]) p.set('posted_within_days', String(DAYS[f.date]));
  if (f.below_min && offset === 0) p.set('below_min', String(f.below_min));
  return p.toString();
}
