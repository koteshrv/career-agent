import { CATEGORIES } from './searchFilters.ts';
export type Count = { key: string; count: number };
export type Overview = {
  jobs: number; companies: number; sources: number; added_24h?: number; closed_24h?: number; added_1h?: number; updated_at: string | null;
  by_country?: Count[]; by_city: Count[]; by_category: Count[]; by_skill: Count[]; by_seniority: Count[]; by_work_mode: Count[]; by_experience: Count[];
  by_sector?: Count[]; government_jobs?: number; banking_jobs?: number; sectors?: Record<string, number>;
  added_last_30d: { date: string; count: number }[];
};
export const FACETS = ['country', 'city', 'category', 'skill', 'seniority', 'work_mode', 'experience'] as const;
export type Facet = (typeof FACETS)[number];
export type Explore = { total: number | null; facets: (Record<Facet, Count[]> & { sector?: Count[]; by_sector?: Count[] }) | null; degraded?: boolean };
export type StatusState = 'operational' | 'degraded' | 'outage';
export type StatusBar = StatusState | 'none';
export type SiteStatus = {
  state: StatusState; updated_at: string;
  components: { id: string; name: string; state: StatusState; uptime_24h: number | null; bars: StatusBar[] }[];
  incidents: { id: string; title: string; body: string; severity: 'info' | 'minor' | 'major'; component: string | null; started_at: string; resolved_at: string | null }[];
};

/** Only the facet params of a URL, in a stable order. */
export function facetParams(sp: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const f of FACETS) [...new Set(sp.getAll(f).filter(Boolean))].sort().forEach((v) => out.append(f, v));
  return out;
}

/** Adds the value if absent, removes it if present. */
export function toggleFilter(sp: URLSearchParams, facet: Facet, value: string): URLSearchParams {
  const cur = sp.getAll(facet);
  const out = new URLSearchParams(sp);
  out.delete(facet);
  (cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value]).forEach((v) => out.append(facet, v));
  return out;
}

/** The same filters as a /jobs link. ponytail: /jobs has no experience-band filter, so that facet is left out. */
export function jobsLink(sp: URLSearchParams): string {
  const out = new URLSearchParams();
  sp.getAll('city').forEach((v) => out.append('cities', v));
  sp.getAll('skill').forEach((v) => out.append('skills', v));
  const one = (from: string, to: string) => { const v = sp.get(from); if (v) out.set(to, v); };
  one('country', 'country'); one('category', 'job_category'); one('seniority', 'seniority'); one('work_mode', 'workplace_type'); one('sector', 'sector');
  // /jobs reads cities and skills as comma lists
  const joined = new URLSearchParams();
  for (const k of new Set(out.keys())) joined.set(k, out.getAll(k).join(','));
  const q = joined.toString();
  return q ? `/jobs?${q}` : '/jobs';
}

export const nf = new Intl.NumberFormat('en-IN');
const regions = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
/** "IN" -> "India"; anything it cannot name stays as is. */
export const countryName = (k: string) => { try { return regions?.of(k) ?? k; } catch { return k; } };
export const label = (k: string) => CATEGORIES[k] ?? k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
