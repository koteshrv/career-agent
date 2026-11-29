/**
 * Pure helpers for the paid-only on-demand full-set exact ranking ("Rank everything").
 * Tested in scripts/rankAll.test.ts using node:test.
 */
import type { ApiError } from './saas/client';

export interface RankAllProgress {
  scanned: number;
  total_estimate: number | null;
}

/** The API's on-demand ranking of a country outside the profile's own scope (rank.country on GET /v1/matches/candidates). */
export interface CountryRank {
  code: string;
  state: 'ready' | 'running' | 'limit' | 'unavailable';
  ranked: number | null;
  progress: RankAllProgress | null;
}

export interface RankAllStatus {
  state: 'idle' | 'running' | 'ready';
  mode?: 'exact' | 'skill_overlap';
  started_at?: string | null;
  finished_at?: string | null;
  ranked?: number | null;
  /** Number today; the API will also send 'basic' (best 1,000 skill and title matches: Free), 'candidates' (best 5,000: Plus) or 'full' (every job in your location (no cap): Pro). Optional, nothing depends on it. */
  depth?: number | 'full' | 'candidates';
  /** What was scanned: 'full' (every job in the user's location: Pro) 'candidates' (best 5,000 matches: Plus) or 'basic' (best 1,000: Free). */
  scan?: 'full' | 'candidates' | 'basic';
  progress?: RankAllProgress | null;
  /** The served list is older than the profile or plan: a new one is being built while this one is shown. */
  refreshing?: boolean;
  country?: CountryRank;
}

export interface RankAllFilterInput {
  q?: string;
  company?: string;
  country?: string;
  workplace?: string;
  date?: string;
  /** Comma-separated, as in the page's ?cities= param. */
  cities?: string;
}

const DAYS: Record<string, number> = { '24h': 1, week: 7, month: 30 };

/** Maps UI toolbar filters to API CandidateFilters shape. */
export function toCandidateFilters(f: RankAllFilterInput): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (f.q?.trim()) out.q = f.q.trim();
  if (f.company?.trim()) out.company = f.company.trim();
  if (f.country?.trim()) out.country = f.country.trim();
  if (f.workplace?.trim()) out.workplace_type = f.workplace.trim();
  if (f.cities?.trim()) out.cities = f.cities.trim();
  if (f.date && DAYS[f.date]) out.posted_within_days = DAYS[f.date];
  return out;
}

/** Formats progress into the user-facing line: "Ranking N of ~M jobs. This takes a few minutes; you can keep browsing." */
export function rankAllProgressText(progress?: RankAllProgress | null): string {
  if (!progress || typeof progress.scanned !== 'number' || progress.scanned === 0) {
    return 'Ranking is queued and starts shortly. Keep browsing.';
  }
  const n = progress.scanned.toLocaleString('en-IN');
  if (typeof progress.total_estimate === 'number' && progress.total_estimate > 0) {
    return `Ranking ${n} of ~${progress.total_estimate.toLocaleString('en-IN')} jobs. Keep browsing.`;
  }
  return `Ranking ${n} jobs. Keep browsing.`;
}

/** Computes percentage (5..100) for the thin progress bar. */
export function rankAllProgressPercent(progress?: RankAllProgress | null): number {
  if (!progress || typeof progress.scanned !== 'number') return 10;
  if (typeof progress.total_estimate === 'number' && progress.total_estimate > 0) {
    const pct = Math.round((progress.scanned / progress.total_estimate) * 100);
    return Math.min(100, Math.max(5, pct));
  }
  // Indeterminate / unknown total: show steady progress capped below 95%
  return Math.min(90, Math.max(10, Math.round(progress.scanned / 30)));
}

/** Maps 429 and other API errors to plain words. */
export function rankAllErrorMessage(error: unknown): string {
  if (!error) return 'Ranking failed. Try again in a moment.';

  const err = error as Partial<ApiError> & { message?: string; status?: number; code?: string };
  const code = err.code || '';
  const message = err.message || '';
  const status = err.status;

  if (status === 429 || code === 'rate_limited' || code === 'builder_busy' || code === 'daily_limit') {
    if (code === 'daily_limit' || /daily/i.test(message)) {
      return 'Ranking limit reached. Try again later.';
    }
    if (code === 'builder_busy' || /busy/i.test(message)) {
      return 'The ranking builder is busy right now. Try again in a minute.';
    }
    return 'Too many requests. Try again in a minute.';
  }

  if (status === 409 || code === 'conflict' || code === 'build_in_progress') {
    return 'A ranking build is already in progress for your account.';
  }

  if (status === 403 || code === 'upgrade_required') {
    return 'Ranking is not available right now.';
  }

  if (message && !/^request failed/i.test(message)) {
    return message;
  }

  return 'Ranking could not be started. Try again in a moment.';
}

export function isRankAllRunning(status?: RankAllStatus | null): boolean {
  return status?.state === 'running';
}

export function isRankAllReady(status?: RankAllStatus | null): boolean {
  return status?.state === 'ready';
}

/**
 * Self-host: For you is rebuilt as crawls add jobs, so an empty list is often one still being built. This is the text
 * for that case (shown instead of "No postings match"); null when the plain empty state is right.
 */
export function forYouEmptyText(rank?: Pick<RankAllStatus, 'state' | 'refreshing'> | null): { title: string; body: string } | null {
  if (!rank || (rank.state !== 'running' && !rank.refreshing)) return null;
  return {
    title: 'Ranking in progress',
    body: rank.state === 'running'
      ? 'Your first ranking is being built from the jobs your crawler found. Matches appear here when it is done.'
      : 'New jobs arrived since your ranking was built. It is being updated; matches appear here when it is done.',
  };
}
