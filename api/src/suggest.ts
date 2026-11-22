import { displayCompany } from './companyName';

/** GET /v1/jobs/suggest: type-ahead names (job titles, companies) from the Meilisearch index. Names only, never a job id, link or person. */
export const SUGGEST_MIN_CHARS = 2;
export const SUGGEST_MAX_CHARS = 60;
export const SUGGEST_TITLES = 5;
export const SUGGEST_COMPANIES = 3;
export const SUGGEST_CACHE_MS = 60_000;

export interface Suggestion { type: 'title' | 'company'; text: string }

/** Every typed word must start a word of the name (so a hit that matched only the description is dropped). */
const matches = (name: string, words: string[]) => {
  const have = name.toLowerCase().split(/[^\p{L}\p{N}+#.]+/u).filter(Boolean);
  return words.every((w) => have.some((h) => h.startsWith(w)));
};

/** Normalised query: trimmed, collapsed spaces, capped; null when too short to be worth a search. */
export function suggestQuery(raw: unknown): string | null {
  const q = (Array.isArray(raw) ? raw[0] : raw);
  if (typeof q !== 'string') return null;
  const s = q.replace(/\s+/g, ' ').trim().slice(0, SUGGEST_MAX_CHARS);
  return s.length >= SUGGEST_MIN_CHARS ? s : null;
}

/** Distinct job titles from the index hits, best match first. Pure. Companies come from rankCompanies, not from job hits. */
export function pickTitles(hits: { title?: unknown }[], q: string): Suggestion[] {
  const words = q.toLowerCase().split(' ').filter(Boolean);
  const titles = new Map<string, string>();
  for (const h of hits) {
    const t = typeof h.title === 'string' ? h.title.replace(/\s+/g, ' ').trim() : '';
    if (t && titles.size < SUGGEST_TITLES && matches(t, words) && !titles.has(t.toLowerCase())) titles.set(t.toLowerCase(), t);
  }
  return [...titles.values()].map((text) => ({ type: 'title' as const, text }));
}

/** Rank order for a company name against a lower-case query: exact 0, prefix 1, substring 2, none -1. */
export const companyMatchRank = (name: string, q: string): number => {
  const n = name.toLowerCase();
  return n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : -1;
};

/** Up to `max` companies from the company index: exact name > prefix > substring, then job_count. Pure. */
export function rankCompanies(companies: { name: string; job_count: number }[], q: string, max = SUGGEST_COMPANIES): Suggestion[] {
  const lq = q.toLowerCase().trim();
  return companies
    .map((c) => ({ c, r: companyMatchRank(c.name, lq) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || b.c.job_count - a.c.job_count)
    .slice(0, max)
    .map((x) => ({ type: 'company' as const, text: displayCompany(x.c.name).trim() }));
}
