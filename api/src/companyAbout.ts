/**
 * Pure deterministic generation of factual company "About" text.
 * No AI calls, no invented claims: synthesised strictly from held index data
 * (job counts, locations, workplace mix, roles/skills, seniority, pay, trend, boards).
 */

import { companyKey } from './companyName';

export interface KeyCount {
  key: string;
  count: number;
}

export interface CompanyAboutInput {
  name: string;
  slug: string;
  jobs: number;
  cities?: string[] | KeyCount[];
  top_cities?: string[] | KeyCount[];
  locations?: string[];
  country_code?: string | null;
  roles?: string[] | KeyCount[];
  top_roles?: string[] | KeyCount[];
  categories?: string[] | KeyCount[];
  by_category?: string[] | KeyCount[];
  skills?: string[] | KeyCount[];
  top_skills?: string[] | KeyCount[];
  seniorities?: string[] | KeyCount[];
  by_seniority?: string[] | KeyCount[];
  workplace_mix?: Record<string, number>;
  boards?: string[];
  salary_min?: number | null;
  salary_max?: number | null;
  currency?: string | null;
  salary_period?: string | null;
  recent_30d?: number | null;
  real_description?: string | null;
  real_source?: string | null;
}

const BOARD_NAMES: Record<string, string> = {
  ashby: 'Ashby',
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  workday: 'Workday',
  recruitee: 'Recruitee',
  smartrecruiters: 'SmartRecruiters',
  bamboohr: 'BambooHR',
  rippling: 'Rippling',
  workable: 'Workable',
  taleo: 'Taleo',
  successfactors: 'SuccessFactors',
  icims: 'iCIMS',
  jazzhr: 'JazzHR',
  paylocity: 'Paylocity',
  jobvite: 'Jobvite',
  pinpointhq: 'Pinpoint',
  personio: 'Personio',
  teamtailor: 'Teamtailor',
  breezy: 'Breezy HR',
};

const SENIORITY_LABELS: Record<string, string> = {
  entry: 'entry-level',
  junior: 'junior',
  mid: 'mid-level',
  senior: 'senior',
  lead: 'lead',
  manager: 'management',
  director: 'director',
  principal: 'principal',
  staff: 'staff-level',
  intern: 'internship',
  executive: 'executive',
};

const CATEGORY_LABELS: Record<string, string> = {
  devops_cloud: 'DevOps & cloud',
  qa_testing: 'QA & testing',
  customer_support: 'customer support',
  hr: 'human resources',
  it: 'IT & systems',
  pr: 'public relations',
};

export function toCompanySlug(name: string): string {
  return companyKey(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function extractKeys(items?: string[] | KeyCount[], max = 5): string[] {
  if (!items || !items.length) return [];
  const list: string[] = [];
  for (const item of items) {
    const k = typeof item === 'string' ? item : item.key;
    if (k && typeof k === 'string' && k.trim()) {
      list.push(k.trim());
    }
    if (list.length >= max) break;
  }
  return list;
}

function titleCase(text: string): string {
  return text
    .split(/\s+/)
    .map((word) => {
      if (/^\(?m\/w\/d\)?$/i.test(word)) return '(m/w/d)';
      return word.replace(/[\p{L}\p{N}]+/gu, (match) => {
        if (/^(and|or|for|in|of|at|the|und|nach|von|zu|für)$/i.test(match)) {
          return match.toLowerCase();
        }
        return match.charAt(0).toUpperCase() + match.slice(1).toLowerCase();
      });
    })
    .join(' ');
}

function joinList(items: string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

export function formatBoardName(board: string): string {
  const b = board.toLowerCase().trim();
  return BOARD_NAMES[b] || (b.charAt(0).toUpperCase() + b.slice(1));
}

export function formatSalarySentence(min?: number | null, max?: number | null, currency?: string | null, period?: string | null): string | null {
  if (min == null && max == null) return null;
  const numMin = min != null ? Number(min) : null;
  const numMax = max != null ? Number(max) : null;
  if ((numMin == null || isNaN(numMin) || numMin <= 0) && (numMax == null || isNaN(numMax) || numMax <= 0)) return null;

  const curr = (currency || '').toUpperCase();
  const sym = curr === 'USD' ? '$' : curr === 'EUR' ? '€' : curr === 'GBP' ? '£' : curr === 'INR' ? '₹' : curr === 'CAD' ? 'CAD ' : curr ? `${curr} ` : '$';
  const effectivePeriod = period ? `per ${period}` : (numMin && numMin > 1000) ? 'per year' : 'per hour';

  const fmt = (n: number) => {
    return `${sym}${Math.round(n).toLocaleString('en-US')}`;
  };

  if (numMin != null && numMax != null && numMin !== numMax) {
    const lo = Math.min(numMin, numMax);
    const hi = Math.max(numMin, numMax);
    return `Disclosed compensation ranges from ${fmt(lo)} to ${fmt(hi)} ${effectivePeriod}.`;
  }
  const single = numMin ?? numMax;
  if (single != null) {
    return `Disclosed compensation is approximately ${fmt(single)} ${effectivePeriod}.`;
  }
  return null;
}

export function buildCompanyAbout(input: CompanyAboutInput): { about: string; source: string } {
  if (input.real_description && input.real_description.trim()) {
    return {
      about: input.real_description.trim(),
      source: input.real_source || 'description',
    };
  }

  const sentences: string[] = [];
  const name = input.name.trim();
  const jobs = Math.max(input.jobs, 1);
  const jobsStr = jobs === 1 ? '1 open role' : `${jobs.toLocaleString('en-US')} open roles`;

  // 1. Hiring count & trend
  const recent = input.recent_30d ?? 0;
  if (recent > 0) {
    if (jobs === 1) {
      sentences.push(`${name} currently has 1 open role indexed on CareerAgent, posted within the last 30 days.`);
    } else if (recent >= jobs) {
      sentences.push(`${name} currently has ${jobsStr} indexed on CareerAgent, all posted within the last 30 days.`);
    } else {
      const posStr = recent === 1 ? '1 new position' : `${recent.toLocaleString('en-US')} new positions`;
      sentences.push(`${name} currently has ${jobsStr} indexed on CareerAgent, with ${posStr} posted in the last 30 days.`);
    }
  } else {
    sentences.push(`${name} currently has ${jobsStr} indexed on CareerAgent.`);
  }

  // 2. Workplace mix & Locations
  const wp = input.workplace_mix || {};
  const remote = wp.remote || 0;
  const hybrid = wp.hybrid || 0;
  const onsite = wp.onsite || 0;
  const wpTotal = remote + hybrid + onsite;

  // Locations / cities
  const rawCities = extractKeys(input.cities || input.top_cities, 3);
  const cities = rawCities.length > 0 ? rawCities : extractKeys(input.locations, 2);

  let locationClause = '';
  if (cities.length > 0) {
    locationClause = ` based in ${joinList(cities)}`;
  } else if (input.country_code && input.country_code.length === 2) {
    locationClause = ` in ${input.country_code.toUpperCase()}`;
  }

  if (wpTotal > 0) {
    const remotePct = Math.round((remote / wpTotal) * 100);
    const hybridPct = Math.round((hybrid / wpTotal) * 100);
    const onsitePct = Math.round((onsite / wpTotal) * 100);

    if (remotePct === 100) {
      sentences.push(`Workplace flexibility is entirely remote${locationClause}.`);
    } else if (onsitePct === 100) {
      sentences.push(`Roles are primarily onsite${locationClause}.`);
    } else if (hybridPct === 100) {
      sentences.push(`Roles follow a hybrid work model${locationClause}.`);
    } else {
      const parts: string[] = [];
      if (onsitePct > 0) parts.push(`${onsitePct}% onsite`);
      if (hybridPct > 0) parts.push(`${hybridPct}% hybrid`);
      if (remotePct > 0) parts.push(`${remotePct}% remote`);
      sentences.push(`Workplace arrangements include ${joinList(parts)}${locationClause}.`);
    }
  } else if (locationClause) {
    sentences.push(`Openings are${locationClause}.`);
  }

  // 3. Roles and Categories
  const roles = extractKeys(input.roles || input.top_roles, 3).map(titleCase);
  const rawCategories = extractKeys(input.categories || input.by_category, 2);
  const categories = rawCategories.map((c) => CATEGORY_LABELS[c.toLowerCase()] || c.toLowerCase().replace(/_/g, ' '));

  if (roles.length > 0 && categories.length > 0) {
    sentences.push(`Hiring spans ${joinList(categories)}, with key roles such as ${joinList(roles)}.`);
  } else if (roles.length > 0) {
    sentences.push(`Active openings include roles such as ${joinList(roles)}.`);
  } else if (categories.length > 0) {
    sentences.push(`Listings are primarily concentrated in ${joinList(categories)}.`);
  }

  // 4. Skills and Seniority
  const skills = extractKeys(input.skills || input.top_skills, 4).map(titleCase);
  const rawSeniority = extractKeys(input.seniorities || input.by_seniority, 2);
  const seniorities = rawSeniority.map((s) => SENIORITY_LABELS[s.toLowerCase()] || s.toLowerCase());

  if (skills.length > 0 && seniorities.length > 0) {
    sentences.push(`Top in-demand skills include ${joinList(skills)}, concentrated across ${joinList(seniorities)} tiers.`);
  } else if (skills.length > 0) {
    sentences.push(`Top in-demand skills include ${joinList(skills)}.`);
  } else if (seniorities.length > 0) {
    sentences.push(`Opportunities are primarily targeted at ${joinList(seniorities)} professionals.`);
  }

  // 5. Pay Range (if disclosed)
  const salarySentence = formatSalarySentence(input.salary_min, input.salary_max, input.currency, input.salary_period);
  if (salarySentence) {
    sentences.push(salarySentence);
  }

  // 6. Career Boards
  if (input.boards && input.boards.length > 0) {
    const formattedBoards = [...new Set(input.boards.map(formatBoardName))];
    if (formattedBoards.length === 1) {
      sentences.push(`Postings are tracked from the company's ${formattedBoards[0]} career board.`);
    } else {
      sentences.push(`Postings are monitored across the company's ${joinList(formattedBoards)} career portals.`);
    }
  }

  return {
    about: sentences.join(' '),
    source: 'computed',
  };
}
