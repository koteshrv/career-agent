/**
 * Live crawl progress (GET /v1/selfhost/status crawler.progress) and run summaries, as the Crawling settings show them.
 * Pure data helpers with no app imports, so scripts/crawlProgress.test.ts runs it in node.
 */
export type CrawlPhase = 'queued' | 'loading_catalog' | 'fetching_listings' | 'fetching_descriptions' | 'saving' | 'expiring';
export interface CrawlBoardProgress { company: string; provider: string | null; phase: CrawlPhase; since: string | null; jobs: number | null; pages_done: number | null; pages_total: number | null }
export interface CrawlProgress {
  phase: CrawlPhase; run_id: string | null; started_at: string | null; updated_at: string | null;
  boards_total: number | null; boards_done: number; current: CrawlBoardProgress[];
  jobs_seen: number; jobs_new: number; jobs_expired: number; errors: number; events: { at: string | null; text: string }[];
}

const PHASE_TEXT: Record<CrawlPhase, string> = {
  queued: 'Waiting for the crawler to pick this up',
  loading_catalog: 'Loading the board catalog',
  fetching_listings: 'Fetching job listings',
  fetching_descriptions: 'Fetching job descriptions',
  saving: 'Saving jobs',
  expiring: 'Closing jobs that are gone',
};
export const phaseText = (p: CrawlPhase | null | undefined) => (p && PHASE_TEXT[p]) || 'Crawling';
const BOARD_PHASE: Partial<Record<CrawlPhase, string>> = { fetching_listings: 'listing', fetching_descriptions: 'descriptions', saving: 'saving', expiring: 'closing gone jobs' };

/** 0..100 when the total is known, else null (an indeterminate bar). */
export function boardsPercent(p: Pick<CrawlProgress, 'boards_done' | 'boards_total'> | null | undefined): number | null {
  if (!p || !p.boards_total) return null;
  return Math.max(0, Math.min(100, Math.round((p.boards_done / p.boards_total) * 100)));
}

/** 42s, 3m 05s, 1h 02m. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
export const since = (iso: string | null | undefined, now = Date.now()) => (iso && !Number.isNaN(Date.parse(iso)) ? duration(now - Date.parse(iso)) : null);

/** One line per board in flight: "listing · 2,930 jobs · 1m 20s" or "descriptions 12 of 300 · 2m 05s". */
export function boardLine(b: CrawlBoardProgress, now = Date.now(), fmt: (n: number) => string = String): string {
  const parts = [BOARD_PHASE[b.phase] ?? phaseText(b.phase).toLowerCase()];
  if (b.phase === 'fetching_descriptions' && b.pages_total) parts[0] = `descriptions ${fmt(b.pages_done ?? 0)} of ${fmt(b.pages_total)}`;
  if (b.jobs !== null && b.jobs !== undefined && b.phase !== 'fetching_descriptions') parts.push(`${fmt(b.jobs)} jobs`);
  const t = since(b.since, now);
  if (t) parts.push(t);
  return parts.join(' · ');
}

/** A run's error entries ({board, company, error} from the crawler, or a plain string) as name + reason. */
export function runErrors(errors: unknown[] | null | undefined): { name: string; reason: string }[] {
  return (errors ?? []).map((e) => {
    if (typeof e === 'string') { const i = e.indexOf(': '); return i > 0 ? { name: e.slice(0, i), reason: e.slice(i + 2) } : { name: 'Run', reason: e }; }
    const o = (e ?? {}) as { board?: unknown; company?: unknown; error?: unknown };
    const name = typeof o.company === 'string' && o.company ? o.company : typeof o.board === 'string' && o.board ? o.board : 'Run';
    return { name, reason: typeof o.error === 'string' && o.error ? o.error : 'Unknown error' };
  });
}

/** "12 of 14" when some boards failed, else the plain count. */
export function boardsCell(boards: number, errors: unknown[] | null | undefined): string {
  const failed = runErrors(errors).filter((e) => e.name !== 'Run').length;
  return failed > 0 && boards > 0 ? `${Math.max(0, boards - failed)} of ${boards}` : String(boards);
}

/** The progress has not moved for this long: say so (the crawler may be busy on one big board, or stopped). */
export const quietFor = (p: CrawlProgress | null | undefined, now = Date.now()) =>
  p?.updated_at ? Math.max(0, now - Date.parse(p.updated_at)) : 0;
