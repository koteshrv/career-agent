/**
 * ONE definition of "which company is this job from". Ingest leaves ATS tenant tags on the name ('Cisco (cisco)',
 * 'Pwc (Nonpublic Postings)', 'TJX (jobs.tjx.com)'), so one employer arrives under several spellings and its logo,
 * company grouping, /v1/companies row and stats slug split. `companyBase` drops a trailing "(tag)" that is such a tag
 * and keeps a meaningful one ('Acme (India)', 'RTX (Collins Aerospace)').
 *
 * A tag is dropped when it:
 *   - repeats the name (equals it, or one starts with the other; at least 3 letters so 'Plus (US)' is safe) or is its
 *     initials ('Lehigh Valley Health Network (LVHN)'),
 *   - holds a '.' or '/' (a host or URL),
 *   - is a slug (a-b, cx_1001) or a short code with digits (R1111, 2023),
 *   - names a careers site or board (careers, postings, portfolio, external, internal, experienced, jobs, portal).
 *
 * migrations/0077_company_key.sql carries the same rules as the SQL functions company_base() / company_key(), which
 * the grouping queries use; test/company-key.test.ts runs both over one table of cases. Change them together.
 */

const SLUG = /^[a-z0-9]+([-_][a-z0-9]+)+$/;
const CODE = /^[a-z]{0,3}_?[0-9]{3,}$/;
const SITE = /careers?|postings?|portfolio|external|\b(jobs|portal|internal|experienced)\b/;

const alnum = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** True when the bracketed `tag` after `base` is ATS/board noise rather than part of the company's name. */
function isNoiseTag(base: string, tag: string): boolean {
  const t = tag.trim().toLowerCase();
  if (!t) return true;
  if (/[./]/.test(t) || SLUG.test(t) || CODE.test(t) || SITE.test(t)) return true;
  const a = alnum(base);
  const b = alnum(t);
  const initials = base.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => w[0]).join('');
  return a === b || (b.length >= 3 && a.startsWith(b)) || (a.length >= 3 && b.startsWith(a)) || (b.length >= 2 && b === initials);
}

/** The company's name without a trailing ATS tag, trimmed, original case ('Cisco (cisco)' -> 'Cisco'). */
export function companyBase(company: string): string {
  const full = company.trim();
  // "<name> (<tag>)": the last "(" opens a tag that holds no parentheses. Plain string work, not a regex: /^(.*?)\s*\(/ is quadratic on spaces.
  const open = full.lastIndexOf('(');
  if (open < 0 || !full.endsWith(')') || full.indexOf(')', open) !== full.length - 1) return full;
  const base = full.slice(0, open).trim();
  return base && isNoiseTag(base, full.slice(open + 1, -1)) ? base : full;
}

/** The grouping key: lower-case `companyBase`. Equals SQL company_key(). */
export const companyKey = (company: string): string => companyBase(company).toLowerCase();

/** Ingest ids with no readable name, by `alnum` of the cleaned name: shown as the employer they are. */
const KNOWN_NAMES: Record<string, string> = { spgi: 'S&P Global', faewgusaasfaprod1: 'Chubb' };

/**
 * The company as shown to a reader (display only; stored data and `companyKey` grouping are unchanged): bracketed ATS tags
 * dropped ('veralto (veralto) [workday] [workday]' -> 'Veralto'), a trailing noise '(tag)' dropped as companyBase does,
 * known ids named ('Spgi' -> 'S&P Global'), an all-lower-case name capitalised.
 */
export function displayCompany(company: string): string {
  if (typeof company !== 'string') return '';
  let c = company.replace(/\s*\[[^\]]*\]/g, '').trim();
  for (let prev = ''; prev !== c;) { prev = c; c = companyBase(c); }
  const known = KNOWN_NAMES[alnum(c)];
  if (known) return known;
  return c && c === c.toLowerCase() ? c.replace(/(^|\s)(\p{L})/gu, (_, s, l) => s + l.toUpperCase()) : c || company.trim();
}

/**
 * The company_keys a `company=` filter matches: its own key, plus every known employer whose name starts with it.
 * Same rule as jobFilter's SQL (exact company_key OR name prefix); Meilisearch has no prefix filter, so the keys are listed. Pure.
 */
export function companyPrefixKeys(names: string[], company: string, max = 200): string[] {
  const lower = company.trim().toLowerCase();
  const keys = new Set([companyKey(company)]);
  if (lower) for (const n of names) { if (keys.size >= max) break; if (n.toLowerCase().startsWith(lower)) keys.add(companyKey(n)); }
  return [...keys];
}
