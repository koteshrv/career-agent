/**
 * Stage 1 returns the nearest jobs by embedding similarity, and employers repost one role many times (Virtusa lists
 * "Lead Software Engineer" per requisition and city, with the same text). Left alone, those fill the top of the list and
 * spend the user's daily AI scores on copies. So: drop copies (same company, title and similarity: identical text gives
 * an identical vector) and let one company take at most `perCompany` places. Input is best first and stays in order.
 */
export function diversify<T extends { company?: string; title?: string; similarity: number | null }>(
  ranked: T[], limit: number, perCompany: number
): T[] {
  const seen = new Set<string>();
  const perCo = new Map<string, number>();
  const out: T[] = [];
  for (const c of ranked) {
    const company = (c.company ?? '').trim().toLowerCase();
    const copy = `${company}|${(c.title ?? '').trim().toLowerCase()}|${c.similarity === null ? 'x' : c.similarity.toFixed(6)}`;
    if (seen.has(copy)) continue;
    if ((perCo.get(company) ?? 0) >= perCompany) continue;
    seen.add(copy);
    perCo.set(company, (perCo.get(company) ?? 0) + 1);
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}
