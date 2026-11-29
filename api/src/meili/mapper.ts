import { companyKey } from '../companyName';
import { detectSector } from '../sector';

export interface MeiliJobDoc {
  id: string;
  title: string;
  company: string;
  skills: string[];
  desc: string;
  location: string | null;
  country: string | null;
  cities: string[];
  workplace_type: string | null;
  employment_type: string | null;
  seniority: string | null;
  job_category: string | null;
  yoe_min: number | null;
  yoe_max: number | null;
  company_key: string;
  posted: number;
  sector: string | null;
}

/** Indexed description length: the first part carries the title, requirements and skills; the tail is benefits and boilerplate. */
export const DESC_CHARS = 10000;

export function cleanDescription(text: string | null | undefined): string {
  if (!text) return '';
  return text.replace(/\s+/g, ' ').trim().slice(0, DESC_CHARS);
}

export function isVisibleJob(job: {
  status?: string | null;
  is_flagged?: boolean | null;
  hidden_reason?: string | null;
}): boolean {
  return job.status === 'active' && !job.is_flagged && job.hidden_reason == null;
}

export function jobToMeiliDoc(row: any): MeiliJobDoc {
  const postedAt = row.posted_at || row.created_at;
  // The sync query selects `posted` as a bigint, which node-pg hands over as a string.
  const postedEpoch = row.posted != null && row.posted !== '' && Number.isFinite(Number(row.posted))
    ? Number(row.posted)
    : postedAt
      ? Math.floor(new Date(postedAt).getTime() / 1000)
      : Math.floor(Date.now() / 1000);

  const skills = Array.isArray(row.skills)
    ? row.skills.filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];

  const cities = Array.isArray(row.cities)
    ? row.cities.filter((c: unknown): c is string => typeof c === 'string' && c.trim().length > 0)
    : [];

  const rawDesc = row.desc !== undefined ? row.desc : (row.cleaned_description || row.raw_description || '');

  return {
    id: String(row.id),
    title: String(row.title || ''),
    company: String(row.company || ''),
    skills,
    desc: cleanDescription(rawDesc),
    location: row.location ? String(row.location) : null,
    country: row.country || row.country_code ? String(row.country || row.country_code).toUpperCase() : null,
    cities,
    workplace_type: row.workplace_type ? String(row.workplace_type) : null,
    employment_type: row.employment_type ? String(row.employment_type) : null,
    seniority: row.seniority ? String(row.seniority).toLowerCase() : null,
    job_category: row.job_category ? String(row.job_category).toLowerCase() : null,
    yoe_min: row.yoe_min !== null && row.yoe_min !== undefined && Number.isFinite(Number(row.yoe_min)) ? Number(row.yoe_min) : null,
    yoe_max: row.yoe_max !== null && row.yoe_max !== undefined && Number.isFinite(Number(row.yoe_max)) ? Number(row.yoe_max) : null,
    company_key: row.company_key ? String(row.company_key) : companyKey(String(row.company || '')),
    posted: postedEpoch,
    sector: row.sector !== undefined && row.sector !== null
      ? String(row.sector)
      : detectSector({
          title: row.title,
          company: row.company,
          skills,
          desc: rawDesc,
        }),
  };
}
