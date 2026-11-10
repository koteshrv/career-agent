/** What the API's `search` block (GET /v1/jobs) means for the page: one calm line, or alternatives when nothing matched. */
export interface SearchInfo {
  mode: 'all' | 'partial' | 'none';
  /** Each word or phrase searched and how many jobs contain it. */
  terms?: { term: string; jobs: number }[];
  expanded?: { from: string; to: string }[];
  /** Whole alternative searches for a `none` result (drop the least selective word, try a synonym). */
  suggestions?: string[];
}

export function searchNotice(s?: SearchInfo | null): { line: string; suggestions: string[] } | null {
  if (!s || s.mode === 'all') return null;
  const suggestions = (s.suggestions ?? []).filter(Boolean).slice(0, 4);
  if (s.mode === 'none') return { line: '', suggestions };
  const words = (s.terms ?? []).map((t) => t.term).filter(Boolean);
  return { line: words.length ? `No job has all of: ${words.join(', ')}. Showing jobs with some of them.` : 'No job has all of those words. Showing jobs with some of them.', suggestions: [] };
}
