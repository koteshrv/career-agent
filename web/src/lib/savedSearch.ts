import { parseQuery } from './nlquery';
import { FILTER_KEYS, chipsFromParams, filtersToParams } from './searchFilters';

const DAYS_TO_DATE: Record<string, string> = { '1': '24h', '7': 'week', '30': 'month' };
/** A saved search's API params back into this page's URL params. Filters are stored as their own params; a search saved
 * before that carries them as `nl` text, which is parsed again. */
export function paramsFromSaved(p: Record<string, string>): URLSearchParams {
  const n = new URLSearchParams();
  // Older searches stored comma terms and a `skills` filter made from typed words; the box is one free-text string now.
  const words = [...new Set([p.q, p.skills].flatMap((v) => String(v ?? '').split(/[,\s]+/)).filter(Boolean))].join(' ');
  if (words) n.set('q', words);
  if (p.company) n.set('company', p.company);
  if (p.country) n.set('country', p.country);
  if (p.workplace_type) n.set('workplace_type', p.workplace_type);
  if (DAYS_TO_DATE[p.posted_within_days]) n.set('date', DAYS_TO_DATE[p.posted_within_days]);
  for (const k of FILTER_KEYS) if (p[k] != null && p[k] !== '') n.set(k, String(p[k]));
  if (String(p.anywhere) === '1' || String(p.anywhere) === 'true') n.set('anywhere', '1');
  if (p.nl) {
    const parsed = parseQuery(p.nl);
    for (const [k, v] of Object.entries(filtersToParams(parsed.filters))) n.set(k, v);
    const text = [parsed.text, ...(parsed.filters.skills ?? [])].join(' ').trim();
    if (text) n.set('q', [n.get('q'), text].filter(Boolean).join(' '));
  }
  return n;
}


/** The Jobs page's URL params as the API's saved-search params (shared by saved searches and search alerts). */
export function savedParamsFromUrl(sp: URLSearchParams) {
  const q = (sp.get('q') || '').trim();
  const company = sp.get('company'), country = sp.get('country'), workplace = sp.get('workplace_type');
  const days = ({ '24h': '1', week: '7', month: '30' } as Record<string, string>)[sp.get('date') || ''];
  const label = chipsFromParams(sp).map((c) => c.label).join(' ');
  const base: Record<string, string> = {
    ...(q ? { q } : {}), ...(company ? { company } : {}), ...(country ? { country } : {}),
    ...(workplace ? { workplace_type: workplace } : {}), ...(days ? { posted_within_days: days } : {}),
  };
  const filters: Record<string, string> = Object.fromEntries(FILTER_KEYS.flatMap((k) => (sp.get(k) ? [[k, sp.get(k)!]] : [])));
  if (sp.get('anywhere') === '1') filters.anywhere = '1';
  return { name: q || label || undefined, base, filters, label };
}
