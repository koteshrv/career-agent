/** One place that turns the page's filters and the profile's search defaults into /v1/jobs parameters. */
/** The profile's search defaults, kept in the account (getSearchDefaults in src/lib/profileStorage.ts). */
export type SearchDefaults = { roles: string; keywords: string; excludes: string; location: string };

export const terms = (s: string) => s.split(',').map((t) => t.trim()).filter(Boolean);

export interface PageFilters {
  q: string;
  company: string;
  date: string;
  country: string;
  workplace: string;
  /** The search box's parsed filters and the filter bar's choices, as the page's URL params (see searchFilters.ts). */
  extra?: URLSearchParams;
  /** Show staffing, scam and ghost postings too. */
  hidden?: boolean;
  /** The user chose "Anywhere": do not narrow to a country. */
  anywhere?: boolean;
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
  // "Open to" beyond India (other countries, remote across APAC or the world) asks for each country (country= per
  // code), the remote reach (remote=, which an older API ignores) and, with no country at all, remote postings only.
  const wide = mode === 'matches' && place?.openTo && !f.country && !indiaOnly(place.openTo) ? place.openTo : null;
  if (wide) {
    openToCountries(wide).forEach((c) => p.append('country', c));
    if (wide.remote !== 'none') p.set('remote', wide.remote);
    if (!openToCountries(wide).length && wide.remote !== 'none' && !f.workplace) p.set('workplace_type', 'remote');
  } else if (mode === 'matches' && place && !f.country) {
    const city = place.cities.length === 1 && !CITY_ALIASES[place.cities[0].toLowerCase()] ? place.cities[0] : '';
    const country = place.openTo?.india ? 'IN' : place.country;
    if (city) p.set('location', country === 'IN' ? `${city}, India` : city);
    else if (country) p.set('country', country);
  }
  if (mode === 'matches' && place?.remoteOnly && !f.workplace) p.set('workplace_type', 'remote');
  if (f.company) p.set('company', f.company);
  const days = f.date === '24h' ? 1 : f.date === 'week' ? 7 : f.date === 'month' ? 30 : 0;
  if (days) p.set('posted_within_days', String(days));
  if (f.country) p.set('country', f.country);
  if (f.workplace) p.set('workplace_type', f.workplace);
  addExtra(p, f);
  return p;
}

/**
 * The structured filters go to the API by name (the nl-search contract); until it reads them, the ones /v1/jobs does read
 * carry the meaning: one city as `location`, skills as extra keyword terms. A request with several cities asks for the
 * country and the page filters the rest.
 */
function addExtra(p: URLSearchParams, f: PageFilters) {
  const x = f.extra;
  if (x) {
    for (const k of ['cities', 'skills', 'yoe_min', 'yoe_max', 'salary_lpa_min', 'salary_lpa_max', 'notice_max_days', 'job_category', 'company_type', 'seniority', 'employment_type']) {
      if (x.get(k)) p.set(k, x.get(k)!);
    }
    const cities = (x.get('cities') || '').split(',').filter(Boolean);
    if (cities.length === 1 && !p.get('location')) p.set('location', `${cities[0]}, India`);
    // ponytail: skills folded into q until the API filters on its skills column; then drop this and the double constraint goes.
    const skills = (x.get('skills') || '').split(',').filter(Boolean);
    if (skills.length) p.set('q', [...new Set([...(p.get('q') || '').split(',').map((t) => t.trim()).filter(Boolean), ...skills])].join(', '));
  }
  if (f.hidden) p.set('include_hidden', '1');
  if (f.anywhere) p.set('anywhere', '1');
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
  /** The profile's "Open to", once the user has set it. */
  openTo?: OpenTo;
}

/** Where the user would take a job: India, how far remote reaches, and countries they would move to (ISO codes). */
export interface OpenTo {
  india: boolean;
  remote: 'none' | 'india' | 'apac' | 'worldwide';
  relocate_countries: string[];
}
export const DEFAULT_OPEN_TO: OpenTo = { india: true, remote: 'india', relocate_countries: [] };

/** India first when it is on, then the relocation countries, uppercase and once each. */
export const openToCountries = (o: OpenTo): string[] =>
  [...new Set([...(o.india ? ['IN'] : []), ...o.relocate_countries.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c))])];

/** India and nothing wider: For you searches as it did before "Open to" existed (one city, or the country). */
const indiaOnly = (o: OpenTo) => o.remote !== 'apac' && o.remote !== 'worldwide' && openToCountries(o).join() === 'IN';
const nothingChosen = (o: OpenTo) => openToCountries(o).length === 0 && o.remote === 'none';

/** Asia-Pacific, for remote postings open across the region. */
export const APAC = new Set('AU NZ JP KR CN HK MO TW SG MY TH VN PH ID IN BD LK NP PK BT MV MM KH LA BN MN FJ PG'.split(' '));

/**
 * Whether a posting fits "Open to". Applied in the browser too, because an older API reads one `country` and ignores
 * `remote`. A posting with no country passes: the API already placed it by its location text.
 */
export function openToAllows(job: { country_code?: string | null; workplace_type?: string | null; location?: string | null }, o: OpenTo): boolean {
  const cc = job.country_code?.toUpperCase();
  if (!cc || nothingChosen(o) || openToCountries(o).includes(cc)) return true;
  const remote = job.workplace_type === 'remote' || /\bremote\b/i.test(job.location || '');
  return remote && (o.remote === 'worldwide' || (o.remote === 'apac' && APAC.has(cc)) || (o.remote === 'india' && cc === 'IN'));
}

const INDIAN_PLACES =
  /\b(india|bengaluru|bangalore|mumbai|navi mumbai|thane|delhi|new delhi|ncr|gurgaon|gurugram|noida|hyderabad|secunderabad|chennai|pune|kolkata|ahmedabad|kochi|cochin|coimbatore|jaipur|chandigarh|mohali|indore|thiruvananthapuram|trivandrum|mysuru|mysore|nagpur|vadodara|bhubaneswar|lucknow|visakhapatnam|vizag|mangaluru|mangalore)\b/i;
/** Cities postings spell two ways; the API matches one spelling, so these are ranked here instead. */
const CITY_ALIASES: Record<string, string> = {
  bengaluru: 'bangalore', bangalore: 'bengaluru', gurugram: 'gurgaon', gurgaon: 'gurugram', mumbai: 'bombay',
  chennai: 'madras', kochi: 'cochin', cochin: 'kochi', mysuru: 'mysore', mysore: 'mysuru', thiruvananthapuram: 'trivandrum',
  trivandrum: 'thiruvananthapuram', visakhapatnam: 'vizag', vizag: 'visakhapatnam', mangaluru: 'mangalore', mangalore: 'mangaluru',
};
/** Whether lower-cased location text names this city, under either of its spellings. */
export const cityMatches = (where: string, city: string) => {
  const k = city.toLowerCase();
  return where.includes(k) || (CITY_ALIASES[k] ? where.includes(CITY_ALIASES[k]) : false);
};
const NOT_A_CITY = /^(remote|anywhere|any|india|work from home|wfh|hybrid|onsite)$/i;

/** Preferred cities, else the search-default locations, else the current city or the contact location. */
export function profilePlace(
  p: { currentCity?: string; preferredCities?: string[]; location?: string; workMode?: string; openTo?: OpenTo },
  d: Pick<SearchDefaults, 'location'>
): Place {
  const fromDefaults = terms(d.location);
  const all = [...(p.preferredCities ?? []), ...fromDefaults, p.currentCity ?? '', p.location ?? ''];
  const firstSet = [p.preferredCities ?? [], fromDefaults, terms(p.currentCity ?? ''), terms(p.location ?? '').slice(0, 1)].find((l) => l.some((c) => !NOT_A_CITY.test(c))) ?? [];
  const cities = [...new Set(firstSet.map((c) => c.trim()).filter((c) => c && !NOT_A_CITY.test(c)))];
  const country = all.some((c) => INDIAN_PLACES.test(c)) ? 'IN' : '';
  const remoteOnly = p.workMode === 'remote' || (fromDefaults.length > 0 && fromDefaults.every((c) => /^remote$/i.test(c)));
  return { country, cities, remoteOnly, ...(p.openTo ? { openTo: p.openTo } : {}) };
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
