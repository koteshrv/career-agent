/** Search-box type-ahead: GET /v1/jobs/suggest returns job titles and companies (names only). */
export interface Suggestion { type: 'title' | 'company'; text: string }

export const SUGGEST_MIN_CHARS = 2;
export const SUGGEST_DEBOUNCE_MS = 250;

/** The request path for what is typed, or null when it is too short (a null SWR key sends nothing). */
export function suggestUrl(input: string, country?: string): string | null {
  const q = input.replace(/\s+/g, ' ').trim();
  if (q.length < SUGGEST_MIN_CHARS) return null;
  const p = new URLSearchParams({ q: q.slice(0, 60) });
  if (country && /^[A-Za-z]{2}$/.test(country)) p.set('country', country.toUpperCase());
  return `/v1/jobs/suggest?${p}`;
}

/** What the API sent, kept only if it has the shape (a stale cache or odd proxy body never reaches the DOM). */
export function cleanSuggestions(body: unknown): Suggestion[] {
  const list = (body as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(list)) return [];
  return list.filter((s): s is Suggestion => !!s && (s.type === 'title' || s.type === 'company') && typeof s.text === 'string' && s.text.trim() !== '').slice(0, 8);
}

/** The highlighted option after ArrowDown/ArrowUp: -1 is the box itself; it wraps through it. */
export function moveActive(active: number, count: number, key: 'ArrowDown' | 'ArrowUp'): number {
  if (count <= 0) return -1;
  if (key === 'ArrowDown') return active + 1 >= count ? -1 : active + 1;
  return active <= -1 ? count - 1 : active - 1;
}

/** A suggestion as a search pill: a comma would split it into two pills. */
export const suggestionQuery = (text: string) => text.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
