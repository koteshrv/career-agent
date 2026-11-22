import { companyKey } from '../companyName';
import type { JobSearch } from '../app';

export function escapeMeiliString(val: string): string {
  return '"' + val.replace(/["\\]/g, '\\$&') + '"';
}

export function buildMeiliQuery(search: JobSearch): string {
  const parts: string[] = [];
  const words = [...(search.qTerms ?? []), ...(search.softTerms ?? [])].join(' ');
  // matchingStrategy `last` drops words from the right when nothing matches them all, so a quoted phrase typed after
  // other words (`python "react native"`) was dropped first. Phrases go first: they are the last thing to be dropped.
  const phrases = words.match(/"[^"]+"/g) ?? [];
  if (words.trim()) parts.push([...phrases, words.replace(/"[^"]+"/g, ' ')].join(' ').replace(/\s+/g, ' ').trim());
  if (search.excludeTerms && search.excludeTerms.length > 0) {
    for (const term of search.excludeTerms) {
      const clean = term.trim();
      if (!clean) continue;
      if (clean.includes(' ')) {
        parts.push(`-"${clean.replace(/"/g, '')}"`);
      } else {
        parts.push(`-${clean}`);
      }
    }
  }
  return parts.join(' ').trim();
}

export interface MeiliFilterOpts {
  /** The India index holds country-less jobs only when their location is Indian (IN_SCOPE_SQL), so for IN a null country counts too (as countryCondition does). */
  nullCountryIsIndia?: boolean;
  /** Named cities also admit jobs with no cities yet; the caller then post-filters them by location text in Postgres (citiesCond). */
  cityTextFallback?: boolean;
  /** company_keys the `company` filter matches (companyPrefixKeys); without it only the exact key. */
  companyKeys?: string[];
}

export function buildMeiliFilter(search: JobSearch, opts: MeiliFilterOpts = {}): string {
  const filters: string[] = [];
  const { countries, workplaceType, nlf = {}, mustSkills = [], postedWithinDays, company } = search;

  // 1. Country filter
  if (countries && countries.length > 0) {
    const byCode = countries.length === 1
      ? `country = ${escapeMeiliString(countries[0])}`
      : `country IN [${countries.map(escapeMeiliString).join(', ')}]`;
    filters.push(opts.nullCountryIsIndia && countries.includes('IN') ? `(${byCode} OR country IS NULL)` : byCode);
  }

  // 2. Workplace type
  const wt = (workplaceType || nlf.workplace || '').toLowerCase();
  const alsoRemote = nlf.remote && !nlf.workplace;
  if (wt && ['remote', 'hybrid', 'onsite'].includes(wt)) {
    filters.push(`workplace_type = ${escapeMeiliString(wt)}`);
  }

  // 3. Cities
  if (nlf.cities && nlf.cities.length > 0) {
    const noCity = nlf.cities.includes('No city listed');
    const named = nlf.cities.filter((c) => c !== 'No city listed');
    const cityClauses: string[] = [];
    if (named.length > 0) {
      if (named.length === 1) {
        cityClauses.push(`cities = ${escapeMeiliString(named[0])}`);
      } else {
        cityClauses.push(`cities IN [${named.map(escapeMeiliString).join(', ')}]`);
      }
    }
    if (noCity || (named.length > 0 && opts.cityTextFallback)) {
      cityClauses.push('(cities IS EMPTY OR cities IS NULL)');
    }
    if (alsoRemote) {
      cityClauses.push('workplace_type = "remote"');
    }
    if (cityClauses.length > 0) {
      filters.push(`(${cityClauses.join(' OR ')})`);
    }
  }

  // 4. Seniority
  const seniorities = (Array.isArray(nlf.seniority) ? nlf.seniority : nlf.seniority ? nlf.seniority.split(',') : [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (seniorities.length > 0) {
    if (seniorities.length === 1) {
      filters.push(`seniority = ${escapeMeiliString(seniorities[0])}`);
    } else {
      filters.push(`seniority IN [${seniorities.map(escapeMeiliString).join(', ')}]`);
    }
  }

  // 5. Job category
  const categories = (Array.isArray(nlf.job_category) ? nlf.job_category : nlf.job_category ? nlf.job_category.split(',') : [])
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
  if (categories.length > 0) {
    // As jobFilter: unenriched jobs (no category) pass only when words are left to match their text.
    const nullCat = (search.qTerms?.length ?? 0) + (search.softTerms?.length ?? 0) > 0 ? ' OR job_category IS NULL' : '';
    if (categories.length === 1) {
      filters.push(`(job_category = ${escapeMeiliString(categories[0])}${nullCat})`);
    } else {
      filters.push(`(job_category IN [${categories.map(escapeMeiliString).join(', ')}]${nullCat})`);
    }
  }

  // 6. Employment type
  if (nlf.employment_type) {
    filters.push(`employment_type = ${escapeMeiliString(nlf.employment_type)}`);
  }

  // 7. YOE
  if (nlf.yoe_min !== undefined || nlf.yoe_max !== undefined) {
    if (nlf.yoe_min !== undefined) {
      filters.push(`(yoe_max >= ${nlf.yoe_min} OR yoe_max IS NULL)`);
    }
    if (nlf.yoe_max !== undefined) {
      filters.push(`(yoe_min <= ${nlf.yoe_max} OR yoe_min IS NULL)`);
    }
  }

  // 8. Fresher
  if (nlf.fresher) {
    filters.push('(yoe_min <= 1 OR yoe_min IS NULL OR seniority IN ["intern", "entry"])');
  }

  // 9. Must skills (every skill must be in the skills array)
  if (mustSkills && mustSkills.length > 0) {
    for (const skill of mustSkills) {
      filters.push(`skills = ${escapeMeiliString(skill)}`);
    }
  }

  // 10. Company
  if (search.companyKeyIn) filters.push(search.companyKeyIn.length ? `company_key IN [${search.companyKeyIn.map(escapeMeiliString).join(', ')}]` : 'company_key = "__none__"');
  if (company && company.trim().length > 0) {
    // Exact company_key or a name prefix, as jobFilter.
    const keys = opts.companyKeys?.length ? opts.companyKeys : [companyKey(company)];
    filters.push(keys.length === 1 ? `company_key = ${escapeMeiliString(keys[0])}` : `company_key IN [${keys.map(escapeMeiliString).join(', ')}]`);
  }

  // 11. Posted within days
  if (postedWithinDays && Number.isInteger(postedWithinDays) && postedWithinDays >= 1) {
    const cutoff = Math.floor(Date.now() / 1000) - (postedWithinDays * 86400);
    filters.push(`posted >= ${cutoff}`);
  }

  // 12. Sector
  const sectors = search.sector?.map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (sectors && sectors.length > 0) {
    if (sectors.length === 1) {
      filters.push(`sector = ${escapeMeiliString(sectors[0])}`);
    } else {
      filters.push(`sector IN [${sectors.map(escapeMeiliString).join(', ')}]`);
    }
  }

  return filters.join(' AND ');
}
