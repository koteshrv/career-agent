/** Display facts for a posting. Every field is optional: a fact that is missing is left out, never guessed. */
import type { Job } from './api.ts';
import { formatListDate } from './utils.ts';

const DAY = 864e5;
const daysSince = (iso?: string | null, now = Date.now()) => {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((now - t) / DAY));
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();


/**
 * "Posted 2d ago · 22 Oct, 1:30 pm" and "Still open · checked today" (checked within two weeks; an older check says nothing useful).
 * A posting whose employer gave no date is "Added": the day we first saw it, not when it was posted.
 */
export function freshness(job: Pick<Job, 'posted_at' | 'created_at' | 'last_verified_at'>, now = Date.now()): { posted: string | null; ago: string | null; exact: string; checked: string | null } {
  const iso = job.posted_at || job.created_at;
  const p = daysSince(iso, now);
  const c = daysSince(job.last_verified_at, now);
  const word = job.posted_at ? 'Posted' : 'Added';
  const ago = p === null ? null : p === 0 ? (word === 'Posted' ? 'Posted today' : 'Added today') : `${word} ${p}d ago`;
  const when = !ago || !iso ? null : `${ago} · ${formatListDate(iso, now)}`;
  return {
    posted: when,
    ago,
    exact: formatListDate(iso, now),
    checked: c === null || c > 14 ? null : `Still open · checked ${c === 0 ? 'today' : c === 1 ? 'yesterday' : `${c}d ago`}`,
  };
}

/** The API's "Posted over 60 days ago" hint, shown on its own on the row (the rest stay in the hints line). */
export const staleSignal = (job: Pick<Job, 'signals'>) => job.signals?.find((s) => /\d+ days/i.test(s.text) || /old|stale/i.test(s.code)) ?? null;

/** The place name before its state or country: "Bengaluru, Karnataka, India" -> "Bengaluru". */
const place = (l: string) => l.split(',')[0].trim();

/** "Bengaluru, Pune +12": the first two places and how many more the group posts (group_places counts distinct places; older responses only have group_size, the postings). */
export function locationSummary(job: Pick<Job, 'location' | 'group_size' | 'group_places' | 'group_locations'>): string | null {
  const own = (job.location || '').split(';').map(place).filter((l) => l && l.toLowerCase() !== 'unknown');
  const names = [...new Set((job.group_locations?.length ? job.group_locations : own).map(place).filter(Boolean))];
  if (!names.length) return null;
  const total = Math.max(job.group_places ?? job.group_size ?? 0, names.length, own.length);
  const shown = names.slice(0, 2);
  const more = total - shown.length;
  return shown.join(', ') + (more > 0 ? ` +${more}` : '');
}

const MONTHS = 12;
/** Pay as LPA [min, max], only for rupees paid per year or month (or an unlabelled figure that is plainly yearly rupees). */
export function salaryLpa(job: Pick<Job, 'country_code' | 'structured_metadata'>): [number, number | null] | null {
  const m = job.structured_metadata;
  const lo0 = m?.salary_min || m?.salary_max;
  if (!m || !lo0) return null;
  const cur = (m.currency || (job.country_code?.toUpperCase() === 'IN' ? 'INR' : '')).toUpperCase();
  if (cur !== 'INR' && cur !== 'RS' && cur !== '₹') return null;
  const k = m.salary_period === 'month' ? MONTHS : m.salary_period === 'hour' ? 0 : 1;
  if (!k) return null;
  const toL = (n: number) => Math.round((n * k) / 1e4) / 10;
  // A bare number under 1,000 with no period is already in lakhs.
  const lakhs = !m.salary_period && lo0 < 1000;
  const f = (n: number) => (lakhs ? n : toL(n));
  const hi = m.salary_min && m.salary_max && m.salary_max > m.salary_min ? f(m.salary_max) : null;
  const lo = f(lo0);
  return lo > 0 ? [lo, hi] : null;
}
export const lpaText = (r: [number, number | null]) => `₹${r[0]}${r[1] ? `–${r[1]}` : ''} LPA`;

export function experienceText(job: Pick<Job, 'structured_metadata'>): string | null {
  const m = job.structured_metadata;
  if (m?.yoe_min == null) return null;
  return m.yoe_max != null && m.yoe_max > m.yoe_min ? `${m.yoe_min}–${m.yoe_max} yrs` : m.yoe_min === 0 && m.yoe_max === 0 ? 'Fresher' : `${m.yoe_min}+ yrs`;
}

export const COMPANY_TYPES: Record<string, string> = { gcc: 'GCC', product: 'Product company', startup: 'Startup', mnc: 'MNC', service: 'IT services' };

/** 'easy' | 'account' | null, from job.apply_process or the posting site's own fields. */
export function applyKind(job: Pick<Job, 'apply_process' | 'structured_metadata'>): 'easy' | 'account' | null {
  const v = String(job.apply_process ?? job.structured_metadata?.site_fields?.apply_process ?? '').toLowerCase();
  if (!v) return null;
  if (/account|log ?in|sign ?(in|up)|regist/.test(v)) return 'account';
  return /easy|quick|direct|guest|no.?(login|account)/.test(v) ? 'easy' : null;
}

export interface Chip { key: string; label: string; tone?: 'good' | 'warn' }

/** The chips for a row or a detail header, in reading order. */
export function jobChips(job: Job): Chip[] {
  const m = job.structured_metadata;
  const out: Chip[] = [];
  const exp = experienceText(job);
  if (exp) out.push({ key: 'exp', label: exp });
  if (m?.seniority) out.push({ key: 'level', label: cap(m.seniority) });
  const pay = salaryLpa(job);
  if (pay) out.push({ key: 'pay', label: lpaText(pay) });
  const n = m?.notice_period_days;
  if (n != null) out.push({ key: 'notice', label: n === 0 ? 'Immediate joiners' : `Notice up to ${n}d` });
  const ct = job.company_type && COMPANY_TYPES[job.company_type.toLowerCase()];
  if (ct) out.push({ key: 'co', label: ct });
  // Only the good news: about three in four postings need an account on the employer's site, so a badge on those is noise.
  if (applyKind(job) === 'easy') out.push({ key: 'apply', label: 'Easy apply', tone: 'good' });
  return out;
}

/** Aggregators whose terms require a credit and a link back; `noGoogle` keeps their postings out of JobPosting JSON-LD. */
export const SOURCES: Record<string, { name: string; noGoogle?: boolean }> = {
  himalayas: { name: 'Himalayas', noGoogle: true },
  remotive: { name: 'Remotive', noGoogle: true },
  weworkremotely: { name: 'We Work Remotely' },
  workatastartup: { name: 'Work at a Startup' },
};
const sourceOf = (job: Pick<Job, 'source'>) => SOURCES[(job.source || '').toLowerCase().replace(/[^a-z]/g, '')];

export function sourceCredit(job: Pick<Job, 'source' | 'source_url'>): { text: string; href: string | null } | null {
  const s = sourceOf(job);
  return s ? { text: `via ${s.name}`, href: job.source_url || null } : null;
}
/** Credited postings apply through their source page. */
export const applyTarget = (job: Pick<Job, 'source' | 'source_url' | 'apply_url' | 'url'>) =>
  (sourceOf(job) && job.source_url) || job.apply_url || job.url;
export const allowJobPostingLd = (job: Pick<Job, 'source'>) => !sourceOf(job)?.noGoogle;

export const HIDDEN_REASONS: Record<string, string> = {
  staffing: 'Hidden by default: posted by a staffing agency, not the employer.',
  scam: 'Hidden by default: it looks like a scam posting.',
  ghost: 'Hidden by default: it looks like a ghost job (reposted with no sign of hiring).',
};
export const hiddenReason = (job: Pick<Job, 'hidden_reason'>) => (job.hidden_reason ? HIDDEN_REASONS[job.hidden_reason] ?? 'Hidden by default.' : null);


/** The enrichment's one-or-two-sentence summary of what the posting asks for. */
export const requirementsLine = (job: Pick<Job, 'structured_metadata'>) => job.structured_metadata?.requirements_summary?.trim() || null;
