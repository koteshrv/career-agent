import useSWR from 'swr';
import { crawling, selfhost, type SelfhostStatus } from '../../lib/selfhost';

/** GET /v1/selfhost/status, refreshed while a crawl runs (every 2 s) and slowly otherwise. One SWR key, so the header chip and the pages share a request. */
export function useSelfhostStatus(fastWhenRunning = true) {
  return useSWR<SelfhostStatus>('selfhost:status', () => selfhost().status(), {
    refreshInterval: (s) => (fastWhenRunning && crawling(s) ? 2000 : 30_000),
    revalidateOnFocus: true,
    dedupingInterval: 1000,
  });
}

export const useCrawlRuns = (poll = false) =>
  useSWR('selfhost:runs', () => selfhost().runs(), { refreshInterval: poll ? 3000 : 0 });

export const useAiConfig = () => useSWR('selfhost:ai', () => selfhost().getAi());
export const useBoardPresets = () => useSWR('selfhost:presets', () => selfhost().presets());
