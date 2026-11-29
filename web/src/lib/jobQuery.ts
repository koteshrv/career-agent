import { FILTER_KEYS } from './searchFilters.ts';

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
  /** The user chose "Anywhere": do not narrow to a country. */
  anywhere?: boolean;
}

/**
 * The page's URL params (or the filters dialog's draft) as /v1/jobs filters. `implicitCountry` is the country the page
 * defaults to when the URL names none; it is visible as a removable pill. Nothing else is ever added.
 */
export function pageFilters(sp: URLSearchParams, implicitCountry = ''): PageFilters {
  const anywhere = sp.get('anywhere') === '1';
  const extra = new URLSearchParams(FILTER_KEYS.flatMap((k) => (sp.get(k) ? [[k, sp.get(k)!] as [string, string]] : [])));
  return { q: sp.get('q') || '', company: sp.get('company') || '', date: sp.get('date') || '', country: sp.get('country') || (anywhere ? '' : implicitCountry), workplace: sp.get('workplace_type') || '', extra, anywhere };
}

/**
 * Splits a search query into pills by commas outside quotes.
 * Multi-word phrases like 'azure apim' stay as one pill unless separated by commas.
 * A phrase wrapped in double quotes is preserved as one exact-phrase pill.
 */
export function splitQueryPills(raw: string): string[] {
  const trimmed = (raw || '').trim();
  if (!trimmed) return [];
  const pills: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
    } else if (char === ',' && !inQuotes) {
      const part = current.trim();
      if (part) pills.push(part);
      current = '';
    } else {
      current += char;
    }
  }
  const last = current.trim();
  if (last) pills.push(last);
  return pills;
}

/**
 * Joins query pills with commas for URL and backend API query param.
 */
export function joinQueryPills(pills: string[]): string {
  return pills.map((p) => p.trim()).filter(Boolean).join(', ');
}

function normalizeTerm(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const parts: string[] = [];
  const quoteRe = /"([^"]*)"/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = quoteRe.exec(trimmed)) !== null) {
    if (match.index > lastIdx) {
      const before = trimmed.slice(lastIdx, match.index).replace(/\s+/g, ' ').trim();
      if (before) parts.push(before);
    }
    parts.push(`"${match[1]}"`);
    lastIdx = quoteRe.lastIndex;
  }
  if (lastIdx < trimmed.length) {
    const after = trimmed.slice(lastIdx).replace(/\s+/g, ' ').trim();
    if (after) parts.push(after);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Normalizes free text query: preserves quotes and leading minus, collapses excess whitespace.
 * Preserves exact phrases in quotes and exclusion terms; separates comma-delimited keywords outside quotes.
 */
export function normalizeQuery(raw: string): string {
  const pills = splitQueryPills(raw);
  if (!pills.length) return '';
  return pills.map(normalizeTerm).filter(Boolean).join(', ');
}

/**
 * THE one builder of /v1/jobs parameters: the results list, its header count and the filters dialog's count all call this,
 * so they cannot disagree. `q` is free text sent as typed (quotes and leading minus preserved; the API ranks, it does not reject).
 * Typed words are never filters. Skills filter only through `must_skills`, set explicitly in More filters. The profile's defaults add nothing.
 */
export function jobsParams(f: PageFilters): URLSearchParams {
  const p = new URLSearchParams();
  const q = normalizeQuery(f.q);
  if (q) p.set('q', q);
  if (f.company) p.set('company', f.company);
  const days = f.date === '24h' ? 1 : f.date === 'week' ? 7 : f.date === 'month' ? 30 : 0;
  if (days) p.set('posted_within_days', String(days));
  if (f.country) p.set('country', f.country);
  if (f.workplace) p.set('workplace_type', f.workplace);
  const x = f.extra;
  if (x) {
    for (const k of FILTER_KEYS) if (x.get(k)) p.set(k, x.get(k)!);
    // One city also goes as `location`, the city alone: the country is its own param, so this works for every country.
    const cities = (x.get('cities') || '').split(',').filter(Boolean);
    if (cities.length === 1) p.set('location', cities[0]);
    // "Include jobs with no stated pay" is only meaningful with a pay or notice filter; off is the only value sent.
    if (p.get('include_unstated') !== '0' || !(p.get('salary_lpa_min') || p.get('salary_lpa_max') || p.get('notice_max_days'))) p.delete('include_unstated');
  }
  if (f.anywhere) p.set('anywhere', '1');
  return p;
}

/** The list's request for a page of results: the shared params plus paging. */
export const listUrl = (f: PageFilters, page: Record<string, string> = {}) => `/v1/jobs?${new URLSearchParams([...jobsParams(f), ...Object.entries(page)])}`;
/** The pending count's request: the list's request, one row. */
export const countUrl = (f: PageFilters) => listUrl(f, { limit: '1' });
/**
 * "About 1,200 matches, showing the first 100, refine your search to narrow it": the count, then how far this caller can page (`depth`, the API's max_depth).
 * A capped count never shows as a bare "1,000+". Never lower than `loaded`, the rows already on screen.
 */
export function countLine(total: number, o: { capped?: boolean; estimated?: boolean; depth?: number; loaded?: number }, noun: string): string {
  total = Math.max(total, o.loaded ?? 0);
  const n = countText(total, o.capped);
  const lead = o.estimated ? `About ${n}` : n;
  const depth = o.depth && o.depth > 0 && (o.capped || o.depth < total) ? `showing the first ${o.depth.toLocaleString('en-IN')}, refine your search to narrow it` : o.capped ? 'only the top results are listed' : '';
  return `${lead} ${noun}${depth ? `, ${depth}` : ''}`;
}
/** "1,000+" when the API stopped counting at its cap. */
export const countText = (total: number, capped?: boolean) => `${total.toLocaleString('en-IN')}${capped ? '+' : ''}`;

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
