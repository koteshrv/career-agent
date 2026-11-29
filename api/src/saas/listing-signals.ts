export interface ListingSignal {
  code: string;
  text: string;
}

export interface ListingSignalsInput {
  status?: string | null;
  posted_at?: string | Date | number | null;
  created_at?: string | Date | number | null;
  first_seen_at?: string | Date | number | null;
  is_expired?: boolean | null;
  hidden_reason?: string | null;
  structured_metadata?: Record<string, any> | null;
  meta?: Record<string, any> | null;
  salary_min?: number | string | null;
  salary_max?: number | string | null;
  repost_count?: number | null;
  dup_count?: number | null;
  [key: string]: any;
}

const SIXTY_DAYS_MS = 60 * 24 * 60 * 60 * 1000;

function parseDate(v: unknown): Date | null {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "string" || typeof v === "number") {
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function parsePositiveNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed !== "") {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

/**
 * Derives quality, staleness, and anomaly signals for a job listing (BADGE ONLY).
 * Pure function: never performs I/O or per-row queries.
 *
 * Signals:
 * - closed: Status closed/expired/archived or employer board removed.
 * - old: Posted or first seen > 60 days ago and still active.
 * - wide_pay_range: Stated maximum salary exceeds 3x minimum (>3x spread).
 * - reposted: Same company + title re-posted across 3+ distinct IDs over time (if cheaply available).
 *
 * Conservative: a wrong flag costs more than a missing one.
 */
export function listingSignals(
  job: ListingSignalsInput | null | undefined,
  now: Date = new Date()
): ListingSignal[] {
  if (!job || typeof job !== "object") return [];

  const signals: ListingSignal[] = [];

  // 1. Closed / no longer on employer site
  const isClosed =
    job.status === "expired" ||
    job.status === "closed" ||
    job.status === "archived" ||
    job.is_expired === true ||
    job.structured_metadata?.is_expired === true ||
    job.meta?.is_expired === true ||
    job.hidden_reason === "board_down";

  if (isClosed) {
    signals.push({ code: "closed", text: "Listing is closed" });
  }

  // 2. Old (> 60 days and still active)
  // Only fires if not closed / expired.
  if (!isClosed && (job.status === "active" || job.status == null)) {
    const date = parseDate(job.posted_at ?? job.first_seen_at ?? job.created_at);
    if (date) {
      const ageMs = now.getTime() - date.getTime();
      if (ageMs > SIXTY_DAYS_MS) {
        signals.push({ code: "old", text: "Posted over 60 days ago" });
      }
    }
  }

  // 3. Wide pay range (> 3x spread)
  const min = parsePositiveNumber(
    job.salary_min ?? job.structured_metadata?.salary_min ?? job.meta?.salary_min
  );
  const max = parsePositiveNumber(
    job.salary_max ?? job.structured_metadata?.salary_max ?? job.meta?.salary_max
  );
  if (min !== null && max !== null && max > 3 * min) {
    signals.push({ code: "wide_pay_range", text: "Wide salary range (>3x spread)" });
  }

  // 4. Reposted (seen 3+ times, if available cheaply on row/meta)
  const repostCountRaw =
    job.repost_count ??
    job.dup_count ??
    job.structured_metadata?.repost_count ??
    job.structured_metadata?.dup_count ??
    job.meta?.repost_count ??
    job.meta?.dup_count;
  const repostCount =
    typeof repostCountRaw === "number" && Number.isFinite(repostCountRaw)
      ? repostCountRaw
      : null;
  if (repostCount !== null && repostCount >= 3) {
    signals.push({ code: "reposted", text: "Reposted 3+ times" });
  }

  return signals;
}

/**
 * Attaches signals to a job object, omitting the `signals` property entirely when empty.
 */
export function attachSignals<T extends Record<string, any>>(job: T, now?: Date): T {
  if (!job || typeof job !== "object") return job;
  const signals = listingSignals(job, now);
  if (signals.length > 0) {
    return { ...job, signals };
  }
  if ("signals" in job) {
    const { signals: _, ...rest } = job;
    return rest as T;
  }
  return job;
}
