/** The one number a job row shows: the AI score (0-5, shown 0-100) when there is one, else the no-AI estimate (0-100). null when neither. */
export function shownScore(evaluation?: { score: number } | null, estimate?: { match?: number } | null): number | null {
  if (evaluation) return Math.round(evaluation.score * 20);
  return typeof estimate?.match === 'number' ? Math.round(estimate.match) : null;
}

/** Best first by the shown score; rows without one go after the scored ones, each group keeping its incoming order. */
export function sortByShownScore<T>(rows: T[], scoreOf: (r: T) => number | null): T[] {
  return rows.map((r, i) => ({ r, i, s: scoreOf(r) })).sort((a, b) => (b.s ?? -1) - (a.s ?? -1) || a.i - b.i).map((x) => x.r);
}
