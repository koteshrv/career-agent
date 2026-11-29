import { useEffect, useState } from 'react';
import { saas } from './client';
import type { Estimate } from '../matchEstimate';

// One estimate per job id, kept for the tab. `asked` is not asked again; a failed batch is retried ONCE after a
// cooldown (`failures` counts per id), so a failing API or a 'no route' answer cannot loop.
const cache = new Map<string, Estimate>();
const asked = new Set<string>();
const failures = new Map<string, number>();
const retryAt = new Map<string, number>();
const RETRY_MS = 30_000;

/** POST /v1/matches/estimate for the ids not asked yet, in batches of 100. Signed out (`enabled` false): no call, nothing returned. */
export function useEstimates(ids: string[], enabled: boolean): Record<string, Estimate> {
  const [, bump] = useState(0);
  const key = enabled ? ids.filter((id) => !asked.has(id) && (retryAt.get(id) ?? 0) <= Date.now()).join(',') : '';
  useEffect(() => {
    if (!enabled) {
      cache.clear();
      asked.clear();
      failures.clear();
      retryAt.clear();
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
        } catch {
          // No estimate for these now; one retry after the cooldown, then they stay unasked-for.
          let retry = false;
          for (const id of todo.slice(i, i + 100)) {
            const n = (failures.get(id) ?? 0) + 1;
            failures.set(id, n);
            if (n < 2) { asked.delete(id); retryAt.set(id, Date.now() + RETRY_MS); retry = true; }
          }
          if (retry) setTimeout(() => bump((n) => n + 1), RETRY_MS + 50);
        }
      }
      bump((n) => n + 1);
    })();
  }, [key, enabled]);
  return enabled ? Object.fromEntries(ids.flatMap((id) => (cache.has(id) ? [[id, cache.get(id)!]] : []))) : {};
}
