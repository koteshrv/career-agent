// Expiry rule for government notices (agreed with the owner).
// - closing date known: open until the end of that day.
// - no closing date: stay open while the notice is still on the official page, up to 6 months after its posted date.
//   With no posted date either, treat it as open (it is listed right now); the source dropping it ends it.
export const DAY_MS = 24 * 60 * 60 * 1000;
export const GOV_NO_DEADLINE_WINDOW_MS = 180 * DAY_MS;

export function isGovOpen(job, now = Date.now()) {
  if (job.closingAt !== undefined) return job.closingAt + DAY_MS > now;
  if (job.postedAt !== undefined) return now - job.postedAt < GOV_NO_DEADLINE_WINDOW_MS;
  return true;
}
