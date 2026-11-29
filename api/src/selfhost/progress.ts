/**
 * Live crawl progress for GET /v1/selfhost/status (crawler.progress). The self-host crawler (seeder selfhost_runner.py
 * `Progress`) keeps `selfhost_state.crawl_progress` while a run is active: board boundaries plus a 2 s heartbeat, deleted
 * when the run ends. This module is pure: it decides whether the stored value is current and rebuilds it from an
 * allowlist of fields (bounded strings and counts), so nothing else a database writer put there reaches the browser.
 */

export const PROGRESS_STALE_MS = 60_000; // no heartbeat for this long and no running run = not running
export const QUEUED_MAX_MS = 10 * 60_000; // an unclaimed request older than this is a crawler that is not there
const PHASES = new Set(['queued', 'loading_catalog', 'fetching_listings', 'fetching_descriptions', 'saving', 'expiring']);
const MAX_EVENTS = 10;
const MAX_CURRENT = 10;

export type CrawlPhase = 'queued' | 'loading_catalog' | 'fetching_listings' | 'fetching_descriptions' | 'saving' | 'expiring';
export interface CrawlBoardProgress { company: string; provider: string | null; phase: CrawlPhase; since: string | null; jobs: number | null; pages_done: number | null; pages_total: number | null }
export interface CrawlProgress {
  phase: CrawlPhase; run_id: string | null; started_at: string | null; updated_at: string | null;
  boards_total: number | null; boards_done: number; current: CrawlBoardProgress[];
  jobs_seen: number; jobs_new: number; jobs_expired: number; errors: number; events: { at: string | null; text: string }[];
}

const text = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 1e9) : null);
const when = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
const phase = (v: unknown): CrawlPhase | null => (typeof v === 'string' && PHASES.has(v) ? (v as CrawlPhase) : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The stored value, cleaned: unknown keys dropped, strings bounded, a bad phase rejected (null). */
export function cleanProgress(raw: unknown): CrawlProgress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const p = phase(r.phase);
  if (!p) return null;
  const current = (Array.isArray(r.current) ? r.current : []).slice(0, MAX_CURRENT).flatMap((c: any) => {
    const company = text(c?.company, 120);
    return company ? [{ company, provider: text(c.provider, 40), phase: phase(c.phase) ?? p, since: when(c.since), jobs: count(c.jobs), pages_done: count(c.pages_done), pages_total: count(c.pages_total) }] : [];
  });
  const events = (Array.isArray(r.events) ? r.events : []).slice(-MAX_EVENTS).flatMap((e: any) => {
    const t = text(e?.text);
    return t ? [{ at: when(e.at), text: t }] : [];
  });
  return {
    phase: p, run_id: typeof r.run_id === 'string' && UUID.test(r.run_id) ? r.run_id : null,
    started_at: when(r.started_at), updated_at: when(r.updated_at),
    boards_total: count(r.boards_total), boards_done: count(r.boards_done) ?? 0, current,
    jobs_seen: count(r.jobs_seen) ?? 0, jobs_new: count(r.jobs_new) ?? 0, jobs_expired: count(r.jobs_expired) ?? 0,
    errors: count(r.errors) ?? 0, events,
  };
}

const empty = (p: CrawlPhase, at: string | null): CrawlProgress => ({
  phase: p, run_id: null, started_at: at, updated_at: at, boards_total: null, boards_done: 0, current: [],
  jobs_seen: 0, jobs_new: 0, jobs_expired: 0, errors: 0, events: [],
});

/**
 * What the status route shows. `running`: the newest run row is unfinished (and not stale by the run rule);
 * `queuedAt`: the oldest unclaimed crawl request, if any. Returns null when nothing is going on.
 * - a progress updated within PROGRESS_STALE_MS, or any progress while a run is running, is shown;
 * - `loading_catalog` (the crawler's daily catalog refresh) is shown only while a request waits on it;
 * - with no usable progress, a request younger than QUEUED_MAX_MS shows as `queued`.
 */
export function liveProgress(raw: unknown, o: { running: boolean; queuedAt: string | null; now: number }): CrawlProgress | null {
  const p = cleanProgress(raw);
  const age = p?.updated_at ? o.now - Date.parse(p.updated_at) : Infinity;
  const queued = o.queuedAt !== null && o.now - Date.parse(o.queuedAt) < QUEUED_MAX_MS;
  if (p && (o.running || age < PROGRESS_STALE_MS) && (p.phase !== 'loading_catalog' || queued)) return p;
  if (queued) return empty('queued', new Date(Date.parse(o.queuedAt!)).toISOString());
  return null;
}
