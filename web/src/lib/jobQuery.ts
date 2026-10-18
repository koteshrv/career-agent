/** One place that turns the page's filters and the profile's search defaults into /v1/jobs parameters. */
export type SearchDefaults = { roles: string; keywords: string; excludes: string; location: string };

export function readSearchDefaults(): SearchDefaults {
  try {
    return { roles: '', keywords: '', excludes: '', location: '', ...JSON.parse(localStorage.getItem('careeragent_global_filters') || '{}') };
  } catch {
    return { roles: '', keywords: '', excludes: '', location: '' };
  }
}

export const writeSearchDefaults = (d: SearchDefaults) => localStorage.setItem('careeragent_global_filters', JSON.stringify(d));

export const terms = (s: string) => s.split(',').map((t) => t.trim()).filter(Boolean);

export interface PageFilters {
  q: string;
  company: string;
  date: string;
  country: string;
  workplace: string;
}

/**
 * Jobs: the user's own search. For you: target roles as alternatives (each comma-separated role is one search
 * term, so "Backend Engineer, Cloud Engineer" finds either), falling back to keywords when no roles are set,
 * and excluded title words. The API reads at most five terms.
 */
export function jobsParams(mode: 'all' | 'matches', f: PageFilters, d: SearchDefaults, place?: Place): URLSearchParams {
  const p = new URLSearchParams();
  let q = f.q.trim();
  // The API ANDs comma-separated terms; the profile's roles and keywords are alternatives, so ask for any.
  // A search typed in the toolbar keeps the default (all terms).
  if (mode === 'matches' && !q) {
    q = (terms(d.roles).length ? terms(d.roles) : terms(d.keywords)).slice(0, 5).join(', ');
    if (q) p.set('match', 'any');
  }
  if (q) p.set('q', q);
  if (mode === 'matches') {
    const ex = terms(d.excludes).slice(0, 10).join(',');
    if (ex) p.set('exclude', ex);
  }
  // For you stays where the profile says the user works, unless the page's own country filter says otherwise.
  // One city goes to the API as location= (city and country); several, or a city with two spellings, ask for the
  // country and placeRank() orders the cities first.
  if (mode === 'matches' && place && !f.country) {
    const city = place.cities.length === 1 && !CITY_ALIASES[place.cities[0].toLowerCase()] ? place.cities[0] : '';
    if (city) p.set('location', place.country === 'IN' ? `${city}, India` : city);
    else if (place.country) p.set('country', place.country);
  }
  if (mode === 'matches' && place?.remoteOnly && !f.workplace) p.set('workplace_type', 'remote');
  if (f.company) p.set('company', f.company);
  const days = f.date === '24h' ? 1 : f.date === 'week' ? 7 : f.date === 'month' ? 30 : 0;
  if (days) p.set('posted_within_days', String(days));
  if (f.country) p.set('country', f.country);
  if (f.workplace) p.set('workplace_type', f.workplace);
  return p;
}

/** Title words to drop client-side too, for API versions that ignore `exclude`. */
export function excludeTerms(d: SearchDefaults): string[] {
  return terms(d.excludes).map((t) => t.toLowerCase());
}

/** Where the profile says the user wants to work. */
export interface Place {
  /** ISO code, '' when the profile does not say. */
  country: string;
  cities: string[];
  remoteOnly: boolean;
}

const INDIAN_PLACES =
  /\b(india|bengaluru|bangalore|mumbai|navi mumbai|thane|delhi|new delhi|ncr|gurgaon|gurugram|noida|hyderabad|secunderabad|chennai|pune|kolkata|ahmedabad|kochi|cochin|coimbatore|jaipur|chandigarh|mohali|indore|thiruvananthapuram|trivandrum|mysuru|mysore|nagpur|vadodara|bhubaneswar|lucknow|visakhapatnam|vizag|mangaluru|mangalore)\b/i;
/** Cities postings spell two ways; the API matches one spelling, so these are ranked here instead. */
const CITY_ALIASES: Record<string, string> = {
  bengaluru: 'bangalore', bangalore: 'bengaluru', gurugram: 'gurgaon', gurgaon: 'gurugram', mumbai: 'bombay',
  chennai: 'madras', kochi: 'cochin', cochin: 'kochi', mysuru: 'mysore', mysore: 'mysuru', thiruvananthapuram: 'trivandrum',
  trivandrum: 'thiruvananthapuram', visakhapatnam: 'vizag', vizag: 'visakhapatnam', mangaluru: 'mangalore', mangalore: 'mangaluru',
};
const NOT_A_CITY = /^(remote|anywhere|any|india|work from home|wfh|hybrid|onsite)$/i;

/** Preferred cities, else the search-default locations, else the current city or the contact location. */
export function profilePlace(
  p: { currentCity?: string; preferredCities?: string[]; location?: string; workMode?: string },
  d: Pick<SearchDefaults, 'location'>
): Place {
  const fromDefaults = terms(d.location);
  const all = [...(p.preferredCities ?? []), ...fromDefaults, p.currentCity ?? '', p.location ?? ''];
  const firstSet = [p.preferredCities ?? [], fromDefaults, terms(p.currentCity ?? ''), terms(p.location ?? '').slice(0, 1)].find((l) => l.some((c) => !NOT_A_CITY.test(c))) ?? [];
  const cities = [...new Set(firstSet.map((c) => c.trim()).filter((c) => c && !NOT_A_CITY.test(c)))];
  const country = all.some((c) => INDIAN_PLACES.test(c)) ? 'IN' : '';
  const remoteOnly = p.workMode === 'remote' || (fromDefaults.length > 0 && fromDefaults.every((c) => /^remote$/i.test(c)));
  return { country, cities, remoteOnly };
}

/** 2: in one of the user's cities, 1: in their country or unplaced/remote, 0: abroad. For you lists 2s first, abroad last. */
export function placeRank(job: { location?: string | null; country_code?: string | null }, place: Place): number {
  const loc = (job.location || '').toLowerCase();
  if (place.cities.some((c) => {
    const k = c.toLowerCase();
    return loc.includes(k) || (CITY_ALIASES[k] ? loc.includes(CITY_ALIASES[k]) : false);
  })) return 2;
  if (!place.country) return job.country_code ? 0 : 1;
  if (job.country_code) return job.country_code.toUpperCase() === place.country ? 1 : 0;
  return !loc || /remote/.test(loc) || (place.country === 'IN' && INDIAN_PLACES.test(loc)) ? 1 : 0;
}
