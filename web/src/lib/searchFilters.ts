/** The search box's parsed filters as URL params, and as removable chips. The API applies them; nothing here hides results after the fact. */
import type { NlFilters } from './nlquery.ts';
import { COMPANY_TYPES } from './jobFacts.ts';
import { sectorLabel } from './sectorApi.ts';

export const CATEGORIES: Record<string, string> = {
  software_engineering: 'Software engineering', data_ai: 'Data / AI', devops_cloud: 'DevOps / Cloud', qa_testing: 'QA / Testing', security: 'Security',
  it_support_infra: 'IT support / infra', product: 'Product', design: 'Design', sales: 'Sales', marketing: 'Marketing', customer_support: 'Customer support',
  operations: 'Operations', finance: 'Finance', hr: 'HR', legal: 'Legal', consulting: 'Consulting', healthcare: 'Healthcare', core_engineering: 'Core engineering', other: 'Other',
};
export const SENIORITY: Record<string, string> = { intern: 'Intern', entry: 'Entry', mid: 'Mid', senior: 'Senior', lead: 'Lead', manager: 'Manager', director: 'Director', executive: 'Executive' };
export const INDUSTRIES: Record<string, string> = {
  it_software: 'IT & software', banking_finance: 'Banking & finance', insurance: 'Insurance', pharma_healthcare: 'Pharma & healthcare',
  manufacturing: 'Manufacturing', retail_consumer: 'Retail & consumer', telecom: 'Telecom', consulting_services: 'Consulting & services',
  energy_utilities: 'Energy & utilities', logistics_transport: 'Logistics & transport', media_entertainment: 'Media & entertainment',
  education: 'Education', government_nonprofit: 'Government & non-profit', real_estate_construction: 'Real estate & construction',
};
export const EMPLOYMENT: Record<string, string> = { full_time: 'Full-time', internship: 'Internship', contract: 'Contract', part_time: 'Part-time' };

/** Every URL param a parsed or picked filter can set (workplace_type and date belong to the older toolbar controls). */
export const FILTER_KEYS = ['cities', 'yoe_min', 'yoe_max', 'salary_lpa_min', 'salary_lpa_max', 'notice_max_days', 'job_category', 'company_type', 'seniority', 'must_skills', 'employment_type', 'sector', 'industry', 'include_unstated'] as const;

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
  const list = (k: string) => g(k).split(',').map((s) => s.trim()).filter(Boolean);
  list('cities').forEach((c) => out.push({ keys: 'cities:' + c, label: c }));
  list('must_skills').forEach((c) => out.push({ keys: 'must_skills:' + c, label: `Must have ${c}` }));
  if (g('yoe_min') || g('yoe_max')) out.push({ keys: 'yoe_min,yoe_max', label: g('yoe_min') && g('yoe_max') ? (g('yoe_min') === g('yoe_max') ? `${g('yoe_min')} yrs` : `${g('yoe_min')}–${g('yoe_max')} yrs`) : g('yoe_min') ? `${g('yoe_min')}+ yrs` : `Up to ${g('yoe_max')} yrs` });
  if (g('salary_lpa_min') || g('salary_lpa_max')) out.push({ keys: 'salary_lpa_min,salary_lpa_max', label: g('salary_lpa_min') && g('salary_lpa_max') ? `₹${g('salary_lpa_min')}–${g('salary_lpa_max')} LPA` : g('salary_lpa_min') ? `₹${g('salary_lpa_min')}+ LPA` : `Up to ₹${g('salary_lpa_max')} LPA` });
  if (g('notice_max_days')) out.push({ keys: 'notice_max_days', label: g('notice_max_days') === '0' ? 'Immediate joiners' : `Notice up to ${g('notice_max_days')} days` });
  list('seniority').forEach((s) => out.push({ keys: 'seniority:' + s, label: SENIORITY[s] ?? s }));
  list('job_category').forEach((c) => out.push({ keys: 'job_category:' + c, label: CATEGORIES[c] ?? c }));
  list('sector').forEach((s) => out.push({ keys: 'sector:' + s, label: sectorLabel(s) }));
  list('industry').forEach((s) => out.push({ keys: 'industry:' + s, label: INDUSTRIES[s] ?? s }));
  if (g('company_type')) out.push({ keys: 'company_type', label: COMPANY_TYPES[g('company_type')] ?? g('company_type') });
  if (g('employment_type')) out.push({ keys: 'employment_type', label: EMPLOYMENT[g('employment_type')] ?? g('employment_type') });
  return out;
}

/** Removes a chip: a `cities:Pune`, `seniority:senior` or `job_category:data_ai` key takes one entry out of its list, anything else drops the params. */
export function removeChip(sp: URLSearchParams, keys: string): URLSearchParams {
  const [k, v] = keys.split(':');
  if (v === undefined) return dropParams(sp, keys);
  const n = new URLSearchParams(sp);
  const rest = (sp.get(k) || '').split(',').map((x) => x.trim()).filter((x) => x && x !== v);
  if (rest.length) n.set(k, rest.join(',')); else n.delete(k);
  return n;
}
