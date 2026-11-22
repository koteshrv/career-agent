import { companyKey } from '../companyName';
import type { JobSearch } from '../app';

export function escapeMeiliString(val: string): string {
  return '"' + val.replace(/["\\]/g, '\\$&') + '"';
}

export function buildMeiliQuery(search: JobSearch): string {
  const parts: string[] = [];
  if (search.qTerms && search.qTerms.length > 0) {
    parts.push(search.qTerms.join(' '));
  }
  if (search.softTerms && search.softTerms.length > 0) {
    parts.push(search.softTerms.join(' '));
  }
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

export function buildMeiliFilter(search: JobSearch): string {
  const filters: string[] = [];
  const { countries, workplaceType, nlf = {}, mustSkills = [], postedWithinDays, company } = search;

  // 1. Country filter
  if (countries && countries.length > 0) {
    if (countries.length === 1) {
      filters.push(`country = ${escapeMeiliString(countries[0])}`);
    } else {
      filters.push(`country IN [${countries.map(escapeMeiliString).join(', ')}]`);
    }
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
    if (noCity) {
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
    if (categories.length === 1) {
      filters.push(`(job_category = ${escapeMeiliString(categories[0])} OR job_category IS NULL)`);
    } else {
      filters.push(`(job_category IN [${categories.map(escapeMeiliString).join(', ')}] OR job_category IS NULL)`);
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
    filters.push(`company_key = ${escapeMeiliString(companyKey(company))}`);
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
