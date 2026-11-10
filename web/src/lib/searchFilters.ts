/** The search box's parsed filters as URL params, as removable chips, and as a client-side check on loaded jobs. */
import type { NlFilters } from './nlquery.ts';
import type { Job } from './api.ts';
import { COMPANY_TYPES, jobPlaces, salaryLpa } from './jobFacts.ts';
import { cityMatches } from './jobQuery.ts';
import { isCompanyBlocked } from './blockedCompanies.ts';

export const CATEGORIES: Record<string, string> = {
  software_engineering: 'Software engineering', data_ai: 'Data / AI', devops_cloud: 'DevOps / Cloud', qa_testing: 'QA / Testing', security: 'Security',
  it_support_infra: 'IT support / infra', product: 'Product', design: 'Design', sales: 'Sales', marketing: 'Marketing', customer_support: 'Customer support',
  operations: 'Operations', finance: 'Finance', hr: 'HR', legal: 'Legal', consulting: 'Consulting', healthcare: 'Healthcare', core_engineering: 'Core engineering', other: 'Other',
};
export const SENIORITY: Record<string, string> = { intern: 'Intern', entry: 'Entry', mid: 'Mid', senior: 'Senior', lead: 'Lead', manager: 'Manager', director: 'Director', executive: 'Executive' };
export const EMPLOYMENT: Record<string, string> = { full_time: 'Full-time', internship: 'Internship', contract: 'Contract', part_time: 'Part-time' };

/** Every URL param a parsed or picked filter can set (workplace_type and date belong to the older toolbar controls). */
export const FILTER_KEYS = ['cities', 'yoe_min', 'yoe_max', 'salary_lpa_min', 'salary_lpa_max', 'notice_max_days', 'job_category', 'company_type', 'seniority', 'must_skills', 'employment_type'] as const;

export function filtersToParams(f: NlFilters): Record<string, string> {
  const o: Record<string, string> = {};
  if (f.cities?.length) o.cities = f.cities.join(',');
  if (f.yoe_min !== undefined) o.yoe_min = String(f.yoe_min);
  if (f.yoe_max !== undefined) o.yoe_max = String(f.yoe_max);
  if (f.salary_lpa_min !== undefined) o.salary_lpa_min = String(f.salary_lpa_min);
  if (f.salary_lpa_max !== undefined) o.salary_lpa_max = String(f.salary_lpa_max);
  if (f.notice_max_days !== undefined) o.notice_max_days = String(f.notice_max_days);
  if (f.job_category) o.job_category = f.job_category;
  if (f.company_type) o.company_type = f.company_type;
  if (f.seniority) o.seniority = f.seniority;
  if (f.employment_type) o.employment_type = f.employment_type;
  if (f.workplace) o.workplace_type = f.workplace;
  if (f.country) o.country = f.country;
  return o;
}

export const dropParams = (sp: URLSearchParams, keys: string) => {
  const n = new URLSearchParams(sp);
  keys.split(',').forEach((k) => n.delete(k));
  return n;
};

export interface FilterChip { keys: string; label: string }

/** One removable chip per active filter (experience and pay each collapse their min and max). */
export function chipsFromParams(sp: URLSearchParams): FilterChip[] {
  const g = (k: string) => sp.get(k) || '';
  const out: FilterChip[] = [];
  const list = (k: string) => g(k).split(',').filter(Boolean);
  list('cities').forEach((c) => out.push({ keys: 'cities:' + c, label: c }));
  list('must_skills').forEach((c) => out.push({ keys: 'must_skills:' + c, label: `Must have ${c}` }));
  if (g('yoe_min') || g('yoe_max')) out.push({ keys: 'yoe_min,yoe_max', label: g('yoe_min') && g('yoe_max') ? (g('yoe_min') === g('yoe_max') ? `${g('yoe_min')} yrs` : `${g('yoe_min')}–${g('yoe_max')} yrs`) : g('yoe_min') ? `${g('yoe_min')}+ yrs` : `Up to ${g('yoe_max')} yrs` });
  if (g('salary_lpa_min') || g('salary_lpa_max')) out.push({ keys: 'salary_lpa_min,salary_lpa_max', label: g('salary_lpa_min') && g('salary_lpa_max') ? `₹${g('salary_lpa_min')}–${g('salary_lpa_max')} LPA` : g('salary_lpa_min') ? `₹${g('salary_lpa_min')}+ LPA` : `Up to ₹${g('salary_lpa_max')} LPA` });
  if (g('notice_max_days')) out.push({ keys: 'notice_max_days', label: g('notice_max_days') === '0' ? 'Immediate joiners' : `Notice up to ${g('notice_max_days')} days` });
  if (g('seniority')) out.push({ keys: 'seniority', label: SENIORITY[g('seniority')] ?? g('seniority') });
  if (g('job_category')) out.push({ keys: 'job_category', label: CATEGORIES[g('job_category')] ?? g('job_category') });
  if (g('company_type')) out.push({ keys: 'company_type', label: COMPANY_TYPES[g('company_type')] ?? g('company_type') });
  if (g('employment_type')) out.push({ keys: 'employment_type', label: EMPLOYMENT[g('employment_type')] ?? g('employment_type') });
  return out;
}

/** Removes a chip: a `cities:Pune` key takes one entry out of its list, anything else drops the params. */
export function removeChip(sp: URLSearchParams, keys: string): URLSearchParams {
  const [k, v] = keys.split(':');
  if (v === undefined) return dropParams(sp, keys);
  const n = new URLSearchParams(sp);
  const rest = (sp.get(k) || '').split(',').filter((x) => x && x !== v);
  if (rest.length) n.set(k, rest.join(',')); else n.delete(k);
  return n;
}

const num = (sp: URLSearchParams, k: string) => (sp.has(k) && sp.get(k) !== '' ? Number(sp.get(k)) : undefined);

/**
 * Whether a loaded job fits the filters. The API will do this server-side once it supports the params; until then this
 * keeps results honest wherever the job carries the data. A fact the job lacks never excludes it.
 * ponytail: filters pages after the fetch, so a narrow filter can show short pages. Drop once the API filters.
 */
export function passes(job: Job, sp: URLSearchParams, blockedCompanies?: string[]): boolean {
  if (blockedCompanies?.length && isCompanyBlocked(job.company, blockedCompanies)) return false;
  const m = job.structured_metadata;
  const cities = (sp.get('cities') || '').split(',').filter(Boolean);
  if (cities.length) {
    const where = jobPlaces(job);
    if (where && !cities.some((c) => cityMatches(where, c))) return false;
  }
  const lo = num(sp, 'yoe_min'), hi = num(sp, 'yoe_max');
  if (m?.yoe_min != null || m?.yoe_max != null) {
    const jl = m.yoe_min ?? 0, jh = m.yoe_max ?? Infinity;
    if ((hi !== undefined && jl > hi) || (lo !== undefined && jh < lo)) return false;
  }
  const pay = salaryLpa(job);
  const want = num(sp, 'salary_lpa_min') ?? num(sp, 'salary_min') ?? num(sp, 'minPay');
  const cap = num(sp, 'salary_lpa_max');
  if (pay) {
    if (want !== undefined && (pay[1] ?? pay[0]) < want) return false;
    if (cap !== undefined && pay[0] > cap) return false;
  } else if (want !== undefined && (m?.salary_min != null || m?.salary_max != null)) {
    const jm = m.salary_max ?? m.salary_min!;
    const wantVal = want < 1000 && jm >= 100_000 ? want * 100_000 : want;
    if (jm < wantVal) return false;
  }
  const notice = num(sp, 'notice_max_days');
  if (notice !== undefined && m?.notice_period_days != null && m.notice_period_days > notice) return false;
  const eq = (k: string, v?: string | null) => !sp.get(k) || !v || sp.get(k) === v.toLowerCase();
  return eq('job_category', m?.job_category) && eq('seniority', m?.seniority) && eq('company_type', job.company_type) && eq('employment_type', job.employment_type);
}

