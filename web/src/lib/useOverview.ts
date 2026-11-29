import useSWR from 'swr';
import { fetchOverview } from './statsApi';
import { readOverview, saveOverview } from './overviewCache';

/** The public stats snapshot (job and company totals, jobs per country and city). The last one seen shows first; undefined only on a first visit. */
export function useOverview(refreshMs = 0) {
  return useSWR('/v1/stats/overview', () => fetchOverview().then((o) => { saveOverview(o); return o; }), {
    fallbackData: readOverview(),
    refreshInterval: refreshMs,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
}
