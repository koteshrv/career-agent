import type { SearchInfo } from './searchNotice.ts';
import { getVisitorId } from './visitor.ts';
import { SELFHOST } from './mode.ts';
// Self-hosted: the page and the API share one origin (nginx proxies /v1), so the base is relative.
const defaultApiUrl = SELFHOST || import.meta.env.DEV ? '' : (import.meta.env.VITE_API_BASE_URL || 'https://api.careeragent.fyi');
// The localStorage override points the app at another API; dev builds only, so a planted value can't redirect production.
export const API_BASE_URL = import.meta.env.DEV && typeof window !== 'undefined'
  ? (localStorage.getItem('careeragent_api_url') || defaultApiUrl)
  : defaultApiUrl;

/**
 * The job index wants a short-lived JWT, minted by POST /v1/auth/session from a Cloudflare Turnstile token.
 * Pages stay public: the first job request waits here, <BotCheck> (mounted once in App) sees it through
 * `botCheck`, runs Turnstile and resolves it, and every request waiting at that moment shares the one check.
 */
const JWT_KEY = 'careeragent_session_jwt';
// The bot-check token lasts 7 days server-side. localStorage keeps it across tabs and restarts so the check runs about
// once a week, not once per tab; it can be empty or throw (private windows, blocked storage), so every access is guarded.
const readJwt = () => { try { return localStorage.getItem(JWT_KEY) || sessionStorage.getItem(JWT_KEY); } catch { return null; } };
const writeJwt = (jwt: string) => { try { localStorage.setItem(JWT_KEY, jwt); } catch { try { sessionStorage.setItem(JWT_KEY, jwt); } catch { /* the next request asks again */ } } };
const clearJwt = () => { try { localStorage.removeItem(JWT_KEY); sessionStorage.removeItem(JWT_KEY); } catch { /* nothing cached */ } };
export type BotCheckWaiting = { resolve: (jwt: string) => void; reject: (e: Error) => void };
let waiting: BotCheckWaiting | null = null;
let pendingJwt: Promise<string> | null = null;
const listeners = new Set<() => void>();
const setWaiting = (w: BotCheckWaiting | null) => {
  waiting = w;
  listeners.forEach((l) => l());
};

/** For useSyncExternalStore: the request waiting on a bot check, if any. */
export const botCheck = {
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  current: () => waiting,
};

export async function exchangeTurnstile(token: string): Promise<string> {
  const visitorId = getVisitorId();
  const res = await fetch(`${API_BASE_URL}/v1/auth/session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(visitorId ? { 'x-visitor-id': visitorId } : {}),
    },
    body: JSON.stringify({ token }),
  });
  const data: { session_token?: string } = await res.json().catch(() => ({}));
  if (!res.ok || !data.session_token) throw new Error('Verification failed');
  return data.session_token;
}

/** The cached JWT, or a fresh one after the bot check. */
export function sessionJwt(): Promise<string> {
  const cached = readJwt();
  if (cached) return Promise.resolve(cached);
  pendingJwt ??= new Promise<string>((resolve, reject) => setWaiting({ resolve, reject }))
    .then((jwt) => {
      writeJwt(jwt);
      return jwt;
    })
    .finally(() => {
      pendingJwt = null;
      setWaiting(null);
    });
  return pendingJwt;
}

/** fetch() against the job index with the bot-check JWT; a rejected JWT (expired) is dropped and re-minted once. */
export async function indexFetch(url: string, init: RequestInit = {}): Promise<Response> {
  // Self-hosted: no bot check and no index JWT; the login cookie rides along.
  if (SELFHOST) return fetch(url, { ...init, credentials: 'include' });
  for (let attempt = 0; ; attempt++) {
    const jwt = await sessionJwt();
    const visitorId = getVisitorId();
    const res = await fetch(url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        Authorization: `Bearer ${jwt}`,
        ...(visitorId ? { 'x-visitor-id': visitorId } : {}),
      },
    });
    if (res.status !== 401 || attempt > 0) return res;
    clearJwt();
  }
}

export interface StructuredMetadata {
  yoe_min?: number | null;
  yoe_max?: number | null;
  seniority?: string | null;
  tech_stack?: string[];
  required_skills?: string[];
  remote_policy?: string | null;
  salary_min?: number | null;
  salary_max?: number | null;
  currency?: string | null;
  location_restrictions?: string[];
  clearance_required?: boolean | null;
  visa_sponsorship?: boolean | null;
  // Enrichment v2 (career-agent-seeder docs/ENRICHMENT_V2.md). Every key may be absent or null.
  core_title?: string | null;
  job_category?: string | null;
  cities?: string[];
  salary_period?: 'year' | 'month' | 'hour' | null;
  notice_period_days?: number | null;
  requirements_summary?: string | null;
  sector?: string | null;
  /** Fields the posting's own site shows, e.g. { apply_process: 'easy' }. */
  site_fields?: { apply_process?: string | null } & Record<string, unknown>;
}

/** One posting of a grouped job: the same role at another location, with its own apply link. */
export interface GroupMember {
  id: string;
  location: string | null;
  country_code?: string | null;
  url: string;
  posted_at?: string | null;
}

export interface Job {
  id: string;
  company: string;
  title: string;
  location: string | null;
  url: string;
  apply_url?: string | null;
  ats_provider?: string;
  workplace_type?: string;
  country_code?: string | null;
  employment_type?: string;
  job_fingerprint?: string;
  description?: string | null;
  cleaned_description?: string | null;
  raw_description?: string | null;
  /** First 2,000 characters of the description, when requested with include=excerpt. */
  excerpt?: string | null;
  structured_metadata?: StructuredMetadata;
  verification_count?: number;
  created_at: string;
  posted_at?: string | null;
  last_verified_at?: string | null;
  // Job groups (career-agent-api migration 0031): list rows carry group_size and group_locations, job detail adds group.
  group_size?: number;
  /** Distinct locations of the group (group_size counts postings, several can share a place). */
  group_places?: number;
  group_locations?: string[];
  group?: GroupMember[];
  // Expected from the API once enrichment lands; each is optional and the UI hides what is missing.
  /** gcc | product | startup | mnc | service */
  company_type?: string | null;
  /** 'easy' | 'account' (or free text containing login/account/easy), when the apply page is known. */
  apply_process?: string | null;
  /** Aggregator the posting came from (himalayas, remotive, weworkremotely, workatastartup); null for direct ATS and career sites. */
  source?: string | null;
  /** The posting's page at that aggregator: the Apply target when the aggregator must be credited. */
  source_url?: string | null;
  /** staffing | scam | ghost, on a job returned only because include_hidden=1 was sent. */
  hidden_reason?: string | null;
  /** Sector slug e.g. 'government', 'banking' (career-agent-api sector contract). */
  sector?: string | null;
  /** Badge-only listing quality hints from the API (closed, old, wide pay range, reposted). Never used to hide or rank. */
  signals?: { code: string; text: string }[];
}

export type { SectorFacetCount, SectorLandingStats } from './sectorApi.ts';
export { extractSectorFacetCounts, extractSectorLandingStats, sectorLabel, KNOWN_SECTORS } from './sectorApi.ts';

export interface CountryFacet {
  code: string;
  name: string;
  count: number;
}

export interface CompanySummary {
  name: string;
  job_count: number;
  industry?: string | null;
}

export interface CompaniesResponse {
  success: boolean;
  totals: { companies: number; active_jobs: number };
  /** Companies per industry among the name matches (not narrowed by `industry`), for the chips. */
  industries?: { key: string; count: number }[];
  companies: CompanySummary[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface CountriesResponse {
  success: boolean;
  countries: CountryFacet[];
}

export interface JobDetailResponse {
  success: boolean;
  job: Job;
}

export interface JobsResponse {
  success: boolean;
  jobs: Job[];
  limit: number;
  offset: number;
  has_more: boolean;
  /** Filtered searches only, on the first page: how many postings match in all. */
  total?: number;
  /** The count stopped at its cap, so `total` is a floor: shown as "1,000+". */
  total_capped?: boolean;
  /** Text searches: `total` is the search engine's estimate, shown as "About N results". */
  total_estimated?: boolean;
  /** Search engine time in milliseconds. */
  search_ms?: number;
  max_depth?: number;
  /** What the API applied: filters, the country it chose, how deep this caller can page, filters it could not apply. */
  applied?: { filters?: Record<string, unknown>; implicit_country?: { code: string; source: string } | null; max_depth?: number; dropped_filters?: string[] };
  /** ISO code the API applied (from the visitor's IP when the request named none). */
  country?: string | null;
  country_source?: 'request' | 'profile' | 'ip' | null;
  /** How the free-text `q` matched: all words, only some (partial) or none, with alternatives (see searchNotice.ts). */
  search?: SearchInfo;
  /** GET /v1/jobs?nl=: what the API parsed; `ignored` lists filters it accepted but does not apply yet. */
  parsed?: { text: string; explain: string[]; ignored: string[] };
  /** Filtered searches by a counted caller: whether the caller's result cap stopped this search, the cap, and what lifts it. */
  capped?: boolean;
  cap?: number;
  reason?: 'sign_in' | 'upgrade' | 'narrow';
  /** Client-side: the search (query string) this page answered; set by the Jobs page. */
  _k?: string;
}

/** The default feed: the newest posting of each company, public (no bot check), the same for everyone, not counted. */
export const DEFAULT_FEED_URL = '/v1/jobs/default';

/**
 * GET /v1/jobs/default, without the bot check or cookies, so the edge can cache it. An API older than the route
 * answers 400/401/404: fall back to the first page of the counted unfiltered feed.
 */
export async function defaultFeedFetcher(path: string = DEFAULT_FEED_URL): Promise<JobsResponse> {
  // The API picks the country itself from Cloudflare's cf-ipcountry header.
  const visitorId = getVisitorId();
  let res: Response;
  try {
    res = await fetch(API_BASE_URL + path, {
      headers: visitorId ? { 'x-visitor-id': visitorId } : undefined,
    });
  } catch {
    throw new ApiError(0, null, false, 'Network error, please check your connection.', 'network_error');
  }
  if (res.ok) return res.json();

  const ra = Number(res.headers.get('retry-after'));
  const retryAfter = Number.isFinite(ra) && ra > 0 ? ra : null;
  const body: { error?: unknown; code?: unknown } = await res.json().catch(() => ({}));
  const code = typeof body?.code === 'string' ? body.code : undefined;
  const serverMsg = typeof body?.error === 'string' ? body.error : '';

  if (res.status >= 500) {
    throw new ApiError(res.status, retryAfter, false, serverMsg, code);
  }
  if (res.status === 400 || res.status === 401 || res.status === 404) {
    return path === DEFAULT_FEED_URL ? { ...((await fetcher('/v1/jobs?limit=20')) as JobsResponse), has_more: false } : ((await fetcher(path.replace('/v1/jobs/default', '/v1/jobs'))) as JobsResponse);
  }
  throw new ApiError(res.status, retryAfter, false, serverMsg, code);
}

export const DAILY_LIMIT_MESSAGE = 'Daily browsing limit reached; resets at midnight UTC.';

export class ApiError extends Error {
  status: number;
  retryAfterSecs: number | null;
  /** A 429 from the daily quota (code daily_quota), not the per-minute limit: retrying today will not help. */
  daily: boolean;
  code?: string;
  serverMessage?: string;
  /** `serverMessage` is the API's own `error` text; a 429 shows it when there is one. */
  constructor(status: number, retryAfterSecs: number | null, daily = false, serverMessage = '', code?: string) {
    super(
      status === 429 && serverMessage
        ? serverMessage
        : daily
        ? DAILY_LIMIT_MESSAGE
        : status === 429
        ? 'Too many requests to the job index. Wait a minute and try again.'
        : serverMessage || (status === 503 ? 'The service is busy right now. Try again in a moment.' : 'An error occurred while fetching the data.')
    );
    this.status = status;
    this.retryAfterSecs = retryAfterSecs;
    this.daily = daily;
    this.code = code;
    this.serverMessage = serverMessage;
  }
}

export const fetcher = async (url: string) => {
  for (let attempt = 0; ; attempt++) {
    // The session cookie identifies a signed-in user to the daily quota. Needs the API
    // build that sends Access-Control-Allow-Credentials (career-agent-api >= 866a43e).
    const res = await indexFetch(API_BASE_URL + url, { credentials: 'include' });
    if (res.ok) return res.json();
    const ra = Number(res.headers.get('retry-after'));
    const retryAfter = Number.isFinite(ra) && ra > 0 ? ra : null;
    const body: { error?: unknown; code?: unknown } = await res.json().catch(() => ({}));
    // The per-minute limiter says Retry-After: 60; the daily quota says code daily_quota and waits for midnight UTC.
    const daily = res.status === 429 && (body?.code === 'daily_quota' || (retryAfter ?? 0) > 120);
    // The per-minute limit: wait as long as the API asks (a minute at most), once, before showing an error.
    if (res.status === 429 && !daily && attempt === 0) {
      await new Promise((r) => setTimeout(r, Math.min(retryAfter ?? 5, 60) * 1000));
      continue;
    }
    const code = typeof body?.code === 'string' ? body.code : undefined;
    const serverMsg = typeof body?.error === 'string' ? body.error : '';
    throw new ApiError(res.status, retryAfter, daily, serverMsg, code);
  }
};

export type ReportReason = 'dead_link' | 'already_closed' | 'spam_or_scam' | 'incorrect_metadata';

export async function reportJob(jobId: string, reason: ReportReason = 'dead_link', details?: string) {
  const res = await indexFetch(`${API_BASE_URL}/v1/jobs/report`, {
    method: 'POST',
    credentials: 'include', // the session cookie, so the admin sees which signed-in user reported
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ 
      job_id: jobId, 
      reason,
      details: details?.trim() || undefined 
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Failed to report job');
  }
  return res.json();
}

/** The indexed posting with this fingerprint, or null. POST /v1/jobs/check costs no daily quota. */
export async function findIndexedJob(fingerprint: string): Promise<{ id: string } | null> {
  const res = await indexFetch(`${API_BASE_URL}/v1/jobs/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fingerprints: [fingerprint] }),
  });
  if (!res.ok) return null;
  const data: { indexed?: Record<string, { id?: string }> } = await res.json().catch(() => ({}));
  const id = data.indexed?.[fingerprint]?.id;
  return id ? { id } : null;
}
