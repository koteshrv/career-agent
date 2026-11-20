/** Opt-in facet counts for GET /v1/jobs (`facets=workplace_type,skills`): which to ask Meilisearch for, and the response shape. Pure. */
export const FACET_NAMES = ['workplace_type', 'seniority', 'job_category', 'employment_type', 'skills', 'sector'] as const;
export const TOP_SKILL_FACETS = 20;

export function parseFacetsParam(raw: unknown): string[] {
  const text = Array.isArray(raw) ? raw.filter((x) => typeof x === 'string').join(',') : typeof raw === 'string' ? raw : '';
  return [...new Set(text.split(',').map((s) => s.trim().toLowerCase()).filter((s) => (FACET_NAMES as readonly string[]).includes(s)))];
}

/** Meilisearch's facetDistribution as `{ name: [{ key, count }] }`, most frequent first; skills cut to the top TOP_SKILL_FACETS. */
export function shapeFacets(dist: Record<string, Record<string, number>> | undefined, names: readonly string[]): Record<string, { key: string; count: number }[]> {
  const out: Record<string, { key: string; count: number }[]> = {};
  for (const name of names) {
    const d = dist?.[name];
    if (!d) continue;
    const rows = Object.entries(d).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
    out[name] = name === 'skills' ? rows.slice(0, TOP_SKILL_FACETS) : rows;
  }
  return out;
}
