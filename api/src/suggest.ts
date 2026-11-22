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

/** Distinct titles first (best match first), then companies; both already ranked by the index. Pure. */
export function pickSuggestions(hits: { title?: unknown; company?: unknown }[], q: string): Suggestion[] {
  const words = q.toLowerCase().split(' ').filter(Boolean);
  const titles = new Map<string, string>(), companies = new Map<string, string>();
  for (const h of hits) {
    const t = typeof h.title === 'string' ? h.title.replace(/\s+/g, ' ').trim() : '';
    if (t && titles.size < SUGGEST_TITLES && matches(t, words) && !titles.has(t.toLowerCase())) titles.set(t.toLowerCase(), t);
    const c = typeof h.company === 'string' ? displayCompany(h.company).trim() : '';
    if (c && companies.size < SUGGEST_COMPANIES && matches(c, words) && !companies.has(c.toLowerCase())) companies.set(c.toLowerCase(), c);
  }
  return [
    ...[...titles.values()].map((text) => ({ type: 'title' as const, text })),
    ...[...companies.values()].map((text) => ({ type: 'company' as const, text })),
  ];
}
