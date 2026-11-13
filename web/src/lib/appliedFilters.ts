/** Every filter narrowing the Jobs list, as one short removable label. The Filters badge is this list's length, so badge and dialog cannot disagree. */
import { countryName } from './countries.ts';
import { chipsFromParams, removeChip } from './searchFilters.ts';

export const WORKPLACE = [{ value: '', label: 'Any workplace' }, { value: 'remote', label: 'Remote' }, { value: 'hybrid', label: 'Hybrid' }, { value: 'onsite', label: 'Onsite' }];
export const DATES = [{ value: '', label: 'Any time' }, { value: '24h', label: 'Past 24 hours' }, { value: 'week', label: 'Past week' }, { value: 'month', label: 'Past month' }];

export interface AppliedFilter {
  id: string;
  label: string;
  /** Params after the user removes this filter. */
  without: (sp: URLSearchParams) => URLSearchParams;
}

const drop = (k: string) => (sp: URLSearchParams) => { const n = new URLSearchParams(sp); n.delete(k); return n; };

/**
 * `implied`: the country the API applied because the request named none (saved profile, else the visitor's IP).
 * Removing it sets anywhere=1, which is how the page already says "no country".
 */
export function appliedFilters(
  sp: URLSearchParams,
  implied?: { country: string; name: string; source: 'profile' | 'ip' | 'request' | null },
): AppliedFilter[] {
  const out: AppliedFilter[] = [];
  const g = (k: string) => sp.get(k) || '';
  if (g('view') === 'all') out.push({ id: 'view', label: 'All jobs, not ranked', without: drop('view') });
  if (g('company')) out.push({ id: 'company', label: g('company'), without: drop('company') });
  if (g('country')) out.push({ id: 'country', label: countryName(g('country')), without: drop('country') });
  else if (implied?.country && g('anywhere') !== '1') {
    out.push({ id: 'country', label: implied.name, without: (p) => { const n = new URLSearchParams(p); n.set('anywhere', '1'); return n; } });
  }
  if (g('anywhere') === '1' && !g('country')) out.push({ id: 'anywhere', label: 'Anywhere', without: drop('anywhere') });
  if (g('workplace_type')) out.push({ id: 'workplace_type', label: WORKPLACE.find((w) => w.value === g('workplace_type'))?.label ?? g('workplace_type'), without: drop('workplace_type') });
  if (g('date')) out.push({ id: 'date', label: DATES.find((d) => d.value === g('date'))?.label ?? g('date'), without: drop('date') });
  for (const c of chipsFromParams(sp)) out.push({ id: c.keys, label: c.label, without: (p) => removeChip(p, c.keys) });
  return out;
}

