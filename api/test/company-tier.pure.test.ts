import { describe, it, expect } from 'vitest';
import { tierSql, TIER_BOOST } from '../src/saas/matching';

describe('tierSql', () => {
  it('orders product > mnc > service and defaults to 0', () => {
    expect(TIER_BOOST.product).toBeGreaterThan(TIER_BOOST.mnc);
    expect(TIER_BOOST.mnc).toBeGreaterThan(TIER_BOOST.service);
    const q = tierSql('j.company');
    expect(q).toContain('company_tier');
    expect(q).toContain('lower(btrim(j.company))');
    expect(q.startsWith('COALESCE(')).toBe(true);
  });
});

import { filtersFromParams, companyTierCond } from '../src/search/nlquery';
import { buildMeiliFilter } from '../src/meili/filter';

describe('company type and industry filters', () => {
  it('parses known values only (gcc has no data)', () => {
    expect(filtersFromParams({ company_type: 'Product,gcc,mnc', industry: 'it_software,Pharma Healthcare,nope' }))
      .toEqual({ company_type: ['mnc', 'product'], industry: ['it_software', 'pharma_healthcare'] });
    expect(filtersFromParams({ company_type: 'gcc' })).toEqual({});
  });
  it('builds one condition per filter', () => {
    expect(companyTierCond('j.company', '$1', '')).toContain('tier = ANY($1::text[])');
    expect(companyTierCond('j.company', '', '$2')).toContain('industry = ANY($2::text[])');
    expect(companyTierCond('j.company', '', '')).toBe('');
  });
  it('sends company keys to the search index', () => {
    const f = (keys: string[]) => buildMeiliFilter({ qTerms: ['java'], countries: ['IN'], limit: 20, offset: 0, sort: 'relevance', companyKeyIn: keys });
    expect(f(['google', 'oracle'])).toContain('company_key IN ["google", "oracle"]');
    expect(f([])).toContain('company_key = "__none__"');
  });
});
