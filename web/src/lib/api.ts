const defaultApiUrl = import.meta.env.DEV ? '' : (import.meta.env.VITE_API_BASE_URL || 'https://api.careeragent.fyi');
export const API_BASE_URL = typeof window !== 'undefined' 
  ? (localStorage.getItem('careeragent_api_url') || defaultApiUrl)
  : defaultApiUrl;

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
}

export interface CountryFacet {
  code: string;
  name: string;
  count: number;
}

export interface CompanySummary {
  name: string;
  job_count: number;
}

export interface CompaniesResponse {
  success: boolean;
  totals: { companies: number; active_jobs: number };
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
  max_depth?: number;
}

export const DAILY_LIMIT_MESSAGE = 'Daily browsing limit reached; resets at midnight UTC.';

export class ApiError extends Error {
  status: number;
  retryAfterSecs: number | null;
  /** A 429 from the daily quota (code daily_quota), not the per-minute limit: retrying today will not help. */
  daily: boolean;
  /** `serverMessage` is the API's own `error` text; a 429 shows it when there is one. */
  constructor(status: number, retryAfterSecs: number | null, daily = false, serverMessage = '') {
    super(
      status === 429 && serverMessage
        ? serverMessage
        : daily
        ? DAILY_LIMIT_MESSAGE
        : status === 429
        ? 'Too many requests to the job index. Wait a minute and try again.'
        : 'An error occurred while fetching the data.'
    );
    this.status = status;
    this.retryAfterSecs = retryAfterSecs;
    this.daily = daily;
  }
}

export const fetcher = async (url: string) => {
  const token = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('careeragent_session_jwt') : null;
  const headers: HeadersInit = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  // No credentials: the deployed API doesn't send Access-Control-Allow-Credentials,
  // so a credentialed request fails CORS and empties the feed. Restore
  // `credentials: 'include'` (signed-in quotas) only after the new API is live.
  const res = await fetch(API_BASE_URL + url, { headers });
  if (!res.ok) {
    const ra = Number(res.headers.get('retry-after'));
    const retryAfter = Number.isFinite(ra) && ra > 0 ? ra : null;
    const body: { error?: unknown; code?: unknown } = await res.json().catch(() => ({}));
    // The per-minute limiter says Retry-After: 60; the daily quota says code daily_quota and waits for midnight UTC.
    const daily = res.status === 429 && (body?.code === 'daily_quota' || (retryAfter ?? 0) > 120);
    throw new ApiError(res.status, retryAfter, daily, typeof body?.error === 'string' ? body.error : '');
  }
  return res.json();
};

export type ReportReason = 'dead_link' | 'already_closed' | 'spam_or_scam' | 'incorrect_metadata';

export async function reportJob(jobId: string, reason: ReportReason = 'dead_link', details?: string) {
  const token = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('careeragent_session_jwt') : null;
  const headers: HeadersInit = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE_URL}/v1/jobs/report`, {
    method: 'POST',
    headers,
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
