/** Pure helpers for the search box and its location menu. */
import type { Count } from './stats.ts';

export interface ChipFit<T> { shown: T[]; hidden: number }

/**
 * The chips that fit a character budget (label plus padding each), the rest as a count for the "+N" chip.
 * One chip always shows, so the box never reads as only "+3".
 */
export function fitChips<T extends { label: string }>(chips: T[], budget: number): ChipFit<T> {
  let used = 0;
  let n = 0;
  for (const c of chips) {
    used += c.label.length + 5;
    if (n > 0 && used > budget) break;
    n++;
  }
  return { shown: chips.slice(0, n), hidden: chips.length - n };
}

/** Cities of the selected country in the API's order (job count, high to low); chosen cities stay listed even when the data omits them. */
export function cityOptions(facet: Count[] | undefined, selected: string[] = [], limit = 20): Count[] {
  const out = (facet ?? []).filter((r) => r.key).slice(0, limit);
  const have = new Set(out.map((r) => r.key.toLowerCase()));
  for (const s of selected) if (!have.has(s.toLowerCase())) { out.push({ key: s, count: 0 }); have.add(s.toLowerCase()); }
  return out;
}

/** Countries that have jobs, most jobs first. `name` turns a code into its name. */
export function countryOptions(byCountry: Count[] | undefined, name: (code: string) => string): { code: string; name: string; count: number }[] {
  return (byCountry ?? []).filter((r) => /^[A-Za-z]{2}$/.test(r.key)).map((r) => ({ code: r.key.toUpperCase(), name: name(r.key.toUpperCase()), count: r.count })).sort((a, b) => b.count - a.count);
}

/** What the location button says: the cities, else the country, else "Anywhere". */
export function locationLabel(cities: string[], country: string, name: (code: string) => string): string {
  if (cities.length) return cities.length === 1 ? cities[0] : `${cities[0]} +${cities.length - 1}`;
  return country ? name(country) : 'Anywhere';
}
