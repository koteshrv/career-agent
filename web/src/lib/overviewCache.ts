import type { Overview } from './stats.ts';

/** The last /v1/stats/overview this browser saw: shown at once on the next visit, then replaced by the fresh one. Never a number written in code. */
export const OVERVIEW_KEY = 'careeragent:overview';

export function parseOverview(raw: string | null): Overview | undefined {
  try {
    const o = raw ? JSON.parse(raw) : null;
    return o && typeof o.jobs === 'number' && o.jobs > 0 && typeof o.companies === 'number' ? (o as Overview) : undefined;
  } catch {
    return undefined;
  }
}

export const readOverview = (store: Pick<Storage, 'getItem'> = localStorage): Overview | undefined => {
  try { return parseOverview(store.getItem(OVERVIEW_KEY)); } catch { return undefined; }
};

export const saveOverview = (o: Overview, store: Pick<Storage, 'setItem'> = localStorage) => {
  try { store.setItem(OVERVIEW_KEY, JSON.stringify(o)); } catch { /* private mode: the next visit just starts from a skeleton */ }
};
