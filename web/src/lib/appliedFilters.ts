/** Every filter narrowing the Jobs list, with where it came from. The Filters badge is this list's length, so badge and dialog cannot disagree. */
import { countryName } from './countries.ts';
import { chipsFromParams, removeChip } from './searchFilters.ts';

import { removeBlockedCompany } from './blockedCompanies.ts';

export const WORKPLACE = [{ value: '', label: 'Any workplace' }, { value: 'remote', label: 'Remote' }, { value: 'hybrid', label: 'Hybrid' }, { value: 'onsite', label: 'Onsite' }];
export const DATES = [{ value: '', label: 'Any time' }, { value: '24h', label: 'Past 24 hours' }, { value: 'week', label: 'Past week' }, { value: 'month', label: 'Past month' }];

export type FilterSource = 'search' | 'profile' | 'location' | 'hidden';
export const SOURCE_LABEL: Record<FilterSource, string> = {
  search: 'from your search',
  profile: 'from your profile',
  location: 'detected location',
  hidden: 'hidden company',
};

export interface AppliedFilter {
  id: string;
  label: string;
  source: FilterSource;
  /** Params after the user removes this filter. */
  without: (sp: URLSearchParams) => URLSearchParams;
  /** Direct removal callback for client-side state (e.g. blocked companies in localStorage). */
  onRemove?: () => void;
}

const drop = (k: string) => (sp: URLSearchParams) => { const n = new URLSearchParams(sp); n.delete(k); return n; };

export interface AppliedFiltersOptions {
  blockedCompanies?: string[];
  onRemoveBlockedCompany?: (company: string) => void;
}

/**
 * `implied`: the country the API applied because the request named none (saved profile, else the visitor's IP).
 * Removing it sets anywhere=1, which is how the page already says "no country".
 */
export function appliedFilters(
  sp: URLSearchParams,
  implied?: { country: string; name: string; source: 'profile' | 'ip' | 'request' | null },
  options?: AppliedFiltersOptions
): AppliedFilter[] {
  const out: AppliedFilter[] = [];
  const g = (k: string) => sp.get(k) || '';
  if (g('company')) out.push({ id: 'company', label: g('company'), source: 'search', without: drop('company') });
  if (g('country')) out.push({ id: 'country', label: `Location: ${countryName(g('country'))}`, source: 'search', without: drop('country') });
  else if (implied?.country && g('anywhere') !== '1') {
    out.push({ id: 'country', label: `Location: ${implied.name}`, source: implied.source === 'profile' ? 'profile' : 'location', without: (p) => { const n = new URLSearchParams(p); n.set('anywhere', '1'); return n; } });
  }
  if (g('anywhere') === '1' && !g('country')) out.push({ id: 'anywhere', label: 'Location: Anywhere', source: 'search', without: drop('anywhere') });
  if (g('workplace_type')) out.push({ id: 'workplace_type', label: WORKPLACE.find((w) => w.value === g('workplace_type'))?.label ?? g('workplace_type'), source: 'search', without: drop('workplace_type') });
  if (g('date')) out.push({ id: 'date', label: DATES.find((d) => d.value === g('date'))?.label ?? g('date'), source: 'search', without: drop('date') });
  for (const c of chipsFromParams(sp)) out.push({ id: c.keys, label: c.label, source: 'search', without: (p) => removeChip(p, c.keys) });
  if (options?.blockedCompanies?.length) {
    for (const company of options.blockedCompanies) {
      out.push({
        id: `blocked:${company.toLowerCase()}`,
        label: `Hide: ${company}`,
        source: 'hidden',
        without: (p) => p,
        onRemove: () => {
          if (options.onRemoveBlockedCompany) options.onRemoveBlockedCompany(company);
          else removeBlockedCompany(company);
        },
      });
    }
  }
  return out;
}

