import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { crawling, selfhost, type SelfhostStatus } from '../../lib/selfhost';

/** An enrichment or embedding run is in flight (the API's status.enrichment.progress). */
export const enriching = (s: SelfhostStatus | undefined) => ['enriching', 'embedding'].includes(s?.enrichment?.progress?.phase ?? '');

/** GET /v1/selfhost/status, refreshed while a crawl or an enrichment run is going (every 2 s) and slowly otherwise. One SWR key, so the header chip and the pages share a request. */
export function useSelfhostStatus(fastWhenRunning = true) {
  return useSWR<SelfhostStatus>('selfhost:status', () => selfhost().status(), {
    refreshInterval: (s) => (fastWhenRunning && (crawling(s) || enriching(s)) ? 2000 : 30_000),
    revalidateOnFocus: true,
    dedupingInterval: 1000,
  });
}

export const useCrawlRuns = (poll = false) =>
  useSWR('selfhost:runs', () => selfhost().runs(), { refreshInterval: poll ? 3000 : 0 });

export const useAiConfig = () => useSWR('selfhost:ai', () => selfhost().getAi());
export const useBoardPresets = () => useSWR('selfhost:presets', () => selfhost().presets());

/** A clock that ticks every second while `on`, for elapsed times. */
export function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
