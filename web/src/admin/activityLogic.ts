import type { Actor, AdminActivityFeedItem } from './api';

/** Who did it. Older APIs omit `actor`: a row with a user is a user, one without is a visitor (never "anonymous"). */
export const actorOf = (it: Pick<AdminActivityFeedItem, 'actor' | 'user_id'>): Actor => it.actor ?? (it.user_id ? 'user' : 'visitor');

/** <input type="date"> values (local days) to the API's since/until: since = start of that day, until = start of the day after. */
export function dayRange(from: string, to: string): { since?: string; until?: string } {
  const out: { since?: string; until?: string } = {};
  const f = from && new Date(`${from}T00:00:00`);
  const t = to && new Date(`${to}T00:00:00`);
  if (f && !Number.isNaN(+f)) out.since = f.toISOString();
  if (t && !Number.isNaN(+t)) { t.setDate(t.getDate() + 1); out.until = t.toISOString(); }
  return out;
}

export const rowKey = (it: AdminActivityFeedItem) => `${it.at}|${it.user_id ?? ''}|${it.type}|${it.summary}`;

/** Auto-refresh: put rows the list does not have yet on top; the pages already loaded (and the scroll position) stay as they are. */
export function prependNew(cur: AdminActivityFeedItem[], fresh: AdminActivityFeedItem[]): AdminActivityFeedItem[] {
  const have = new Set(cur.map(rowKey));
  const add = fresh.filter((it) => !have.has(rowKey(it)));
  return add.length ? [...add, ...cur] : cur;
}
