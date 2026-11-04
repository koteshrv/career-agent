/**
 * Which country the jobs list narrows to when the visitor has not chosen one: an explicit pick wins ("Anywhere" is a pick),
 * then the API's own answer (saved profile, else the visitor's IP), then the IP seen by /api/geo, then India (the corpus is India-heavy).
 * '' means no country filter.
 */
export function defaultCountry(o: { param?: string | null; anywhere?: boolean; served?: string | null; geo?: string | null }): string {
  const ok = (c?: string | null) => (c && /^[A-Za-z]{2}$/.test(c) && !/^(xx|t1)$/i.test(c) ? c.toUpperCase() : '');
  if (o.param) return o.param;
  if (o.anywhere) return '';
  return ok(o.served) || ok(o.geo) || 'IN';
}
