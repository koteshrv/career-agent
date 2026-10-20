import { useEffect, useState } from 'react';
import { saas } from './client';
import type { Estimate } from '../matchEstimate';

// One estimate per job id, kept for the tab. `asked` is never retried, so a failing API cannot loop.
const cache = new Map<string, Estimate>();
const asked = new Set<string>();

/** POST /v1/matches/estimate for the ids not asked yet, in batches of 100. Signed out (`enabled` false): no call, nothing returned. */
export function useEstimates(ids: string[], enabled: boolean): Record<string, Estimate> {
  const [, bump] = useState(0);
  const key = enabled ? ids.filter((id) => !asked.has(id)).join(',') : '';
  useEffect(() => {
    if (!enabled) {
      cache.clear();
      asked.clear();
      return;
    }
    if (!key) return;
    const todo = key.split(',');
    todo.forEach((id) => asked.add(id));
    (async () => {
      for (let i = 0; i < todo.length; i += 100) {
        try {
          const r = await saas().estimateMatches(todo.slice(i, i + 100));
          for (const [id, e] of Object.entries(r.estimates ?? {})) cache.set(id, e);
        } catch { /* an API without the route: no estimate */ }
      }
      bump((n) => n + 1);
    })();
  }, [key, enabled]);
  return enabled ? Object.fromEntries(ids.flatMap((id) => (cache.has(id) ? [[id, cache.get(id)!]] : []))) : {};
}
