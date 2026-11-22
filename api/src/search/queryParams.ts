import { JOB_CATEGORIES, SENIORITIES, EMPLOYMENT_TYPES } from './nlquery';
import { SECTOR_IDS } from '../sector';

/** Query parameters GET /v1/jobs reads; anything else is named back in `ignored_params`. Keep in step with the route. */
export const JOBS_PARAMS: readonly string[] = [
  'q', 'nl', 'skills', 'must_skills', 'company', 'workplace_type', 'country', 'country_code', 'location', 'ats_provider',
  'posted_within_days', 'sector', 'exclude', 'include', 'include_hidden', 'anywhere', 'sort', 'limit', 'offset', 'cities',
  'yoe_min', 'yoe_max', 'salary_lpa_min', 'salary_lpa_max', 'notice_max_days', 'include_unstated', 'seniority', 'job_category', 'employment_type', 'facets',
];

/** The closed vocabularies: param -> accepted values (as the route normalises them: lower-case, spaces and dashes as `_`). */
export const VOCAB: Record<string, readonly string[]> = {
  workplace_type: ['remote', 'hybrid', 'onsite'],
  seniority: SENIORITIES,
  job_category: JOB_CATEGORIES,
  employment_type: [...EMPLOYMENT_TYPES],
  sector: [...SECTOR_IDS],
};

/** Levenshtein distance, early exit above `max`. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** The closest known name within a distance that grows with its length (1 under 5 letters, else 2), or undefined. */
export function didYouMean(name: string, known: readonly string[]): string | undefined {
  const n = name.toLowerCase();
  const max = n.length < 5 ? 1 : 2;
  let best: string | undefined, bestD = max + 1;
  for (const k of known) {
    const d = editDistance(n, k, max);
    if (d < bestD) { best = k; bestD = d; }
  }
  return best;
}

export interface IgnoredParam { name: string; did_you_mean?: string }
export interface IgnoredValue { param: string; value: string; did_you_mean?: string }

/** Unknown parameter names and unknown values of the closed vocabularies in a request's query. Pure; additive, never an error. */
export function checkParams(query: Record<string, unknown>, known: readonly string[] = JOBS_PARAMS): { ignored_params: IgnoredParam[]; ignored_values: IgnoredValue[] } {
  const ignored_params: IgnoredParam[] = [], ignored_values: IgnoredValue[] = [];
  for (const name of Object.keys(query).slice(0, 50)) {
    if (known.includes(name)) continue;
    const s = didYouMean(name, known);
    ignored_params.push({ name: name.slice(0, 64), ...(s ? { did_you_mean: s } : {}) });
  }
  for (const [param, vocab] of Object.entries(VOCAB)) {
    const raw = query[param];
    const text = Array.isArray(raw) ? raw.filter((x) => typeof x === 'string').join(',') : typeof raw === 'string' ? raw : '';
    for (const part of text.split(',').slice(0, 20)) {
      const v = part.trim().toLowerCase().replace(/[ -]/g, '_');
      if (!v || vocab.includes(v)) continue;
      const s = didYouMean(v, vocab);
      ignored_values.push({ param, value: part.trim().slice(0, 64), ...(s ? { did_you_mean: s } : {}) });
    }
  }
  return { ignored_params, ignored_values };
}
