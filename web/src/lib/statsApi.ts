import { API_BASE_URL } from './api';
import type { Explore, Overview, SiteStatus } from './stats';

/** The statistics endpoints are public: no session, no bot check. */
async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
export const fetchOverview = (s?: AbortSignal) => getJson<Overview>('/v1/stats/overview', s);
export const fetchExplore = (sp: URLSearchParams, s?: AbortSignal) => getJson<Explore>(`/v1/stats/explore?${sp}`, s);
export const fetchStatus = (s?: AbortSignal) => getJson<SiteStatus>('/v1/status/public', s);

