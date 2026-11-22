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

export const ESTIMATED_TITLE = 'Estimated: computed from skills, target roles and experience for every job, not read by AI';

const WORD: Record<MatchLabel, string> = { strong: 'Strong match', good: 'Good match', fair: 'Fair match', low: 'Low match' };
export const clamp = (n: number) => Math.round(Math.min(100, Math.max(0, n)));

/** The server's label, else one derived from the number (an API that sends only `match`). */
export function labelOf(match: number, label?: MatchLabel): MatchLabel {
  if (label && label in WORD) return label;
  return match >= 75 ? 'strong' : match >= 55 ? 'good' : match >= 35 ? 'fair' : 'low';
}

export const TINT = { strong: 'bg-tint-green', good: 'bg-tint-green', fair: 'bg-tint-yellow', low: 'bg-muted' } as const;

/** Word for an estimate's number: "Strong match", "Good match"... */
export const matchWord = (match: number, label?: MatchLabel) => WORD[labelOf(match, label)];

/** The one line under a score: the AI's reason (first sentence), else "Matches A, B, C" from the skills in common. */
export function scoreReason(aiReason?: string | null, e?: Pick<Estimate, 'skills_have' | 'skills_missing'>): string | null {
  const text = aiReason?.trim();
  const first = text?.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
  if (first) return first;
  if (!e?.skills_have?.length) return null;
  const have = `Matches ${e.skills_have.slice(0, 4).join(', ')}`;
  return e.skills_missing?.length ? `${have} · Missing ${e.skills_missing.slice(0, 3).join(', ')}` : have;
}
/** Does the user's skill list contain this job chip (case-insensitive)? */
export const hasSkill = (have: string[] | undefined, name: string) => Boolean(have?.some((s) => s.trim().toLowerCase() === name.trim().toLowerCase()));

export interface ForYouFilters { q?: string; company?: string; country?: string; workplace?: string; date?: string; cities?: string; company_type?: string; industry?: string; below_min?: number; sort?: 'newest' | 'ai'; ai_only?: boolean; profile_off?: string }
const DAYS: Record<string, number> = { '24h': 1, week: 7, month: 30 };
/** The toolbar's filters as GET /v1/matches/candidates params; empty ones are left out. */
export function candidateParams(f: ForYouFilters, limit: number, offset: number): string {
  const p = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (f.q?.trim()) p.set('q', f.q.trim());
  if (f.company) p.set('company', f.company);
  if (f.country) p.set('country', f.country);
  if (f.workplace) p.set('workplace_type', f.workplace);
  if (f.date && DAYS[f.date]) p.set('posted_within_days', String(DAYS[f.date]));
  if (f.cities) p.set('cities', f.cities);
  if (f.company_type) p.set('company_type', f.company_type);
  if (f.industry) p.set('industry', f.industry);
  if (f.sort) p.set('sort', f.sort);
  if (f.ai_only) p.set('ai_only', '1');
  if (f.profile_off) p.set('profile_off', f.profile_off); // the API may not know it yet; the list then still follows the profile
  if (f.below_min && offset === 0) p.set('below_min', String(f.below_min));
  return p.toString();
}
