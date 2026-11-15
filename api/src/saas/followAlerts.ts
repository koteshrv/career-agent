import { companyKey as canonKey } from '../companyName';
import { parseQuery } from '../search/nlquery';
import { buildPlan, textCond } from '../search/rank';

/**
 * Pure logic for followed-company and saved-search alerts (no DB, no network): limits, the push state shown to the
 * client, the watermark window, the SQL filter of a saved search, dedupe and message batching. The routes are in
 * follows.ts, the tick in alerts.ts (runFollowAlerts), the Telegram send in telegram.ts (sendFollowAlerts).
 */
export const MAX_FOLLOWS = 10;
export const MAX_SEARCH_ALERTS = 5;
/** Jobs per Telegram message. */
export const ALERT_BATCH = 10;
/** Jobs read per source per tick, newest first. */
export const TICK_JOB_LIMIT = 50;
/** The tick re-reads this much before the watermark: a seeder transaction can commit after a later one with an earlier created_at. telegram_alerts dedupes the overlap. */
export const OVERLAP_MS = 10 * 60_000;
/** A watermark older than this (user was not Pro, tick down) is clamped: no flood of week-old jobs. */
export const MAX_LOOKBACK_MS = 48 * 3600_000;
/** "New since I looked" looks back at most this far and counts at most NEW_COUNT_CAP. */
export const NEW_COUNT_DAYS = 30;
export const NEW_COUNT_CAP = 99;

/** Follow key = the ONE canonical company key (companyName.ts), so a follow on 'cisco' matches 'Cisco (cisco)'. */
export const companyKey = (name: string): string => canonKey(name.replace(/\0/g, ''));

export type PushReason = 'upgrade_required' | 'telegram_not_linked' | null;

/** What the client is told: `push` is the stored wish, `push_enabled` whether a tick will deliver it, `push_reason` why not. */
export function pushState(push: boolean, entitled: boolean, telegramLinked: boolean): { push: boolean; push_enabled: boolean; push_reason: PushReason } {
  if (!push) return { push, push_enabled: false, push_reason: null };
  if (!entitled) return { push, push_enabled: false, push_reason: 'upgrade_required' };
  if (!telegramLinked) return { push, push_enabled: false, push_reason: 'telegram_not_linked' };
  return { push, push_enabled: true, push_reason: null };
}

/** Jobs created after this are candidates for the tick: the watermark minus the overlap, never older than the lookback. */
export function sinceFor(watermark: Date, now: Date): Date {
  return new Date(Math.max(watermark.getTime() - OVERLAP_MS, now.getTime() - MAX_LOOKBACK_MS));
}

export const chunk = <T>(items: T[], size = ALERT_BATCH): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

export interface FollowJob { job_id: string; title: string; company: string; location: string | null }
export interface AlertGroup { id: string; kind: 'company' | 'search'; label: string; jobs: FollowJob[] }

/** Drops jobs already alerted to the user and jobs an earlier group of this run already carries (first group wins). */
export function dedupeGroups(groups: AlertGroup[], alreadySent: Set<string>): AlertGroup[] {
  const seen = new Set(alreadySent);
  return groups.map((g) => ({
    ...g,
    jobs: g.jobs.filter((j) => {
      if (seen.has(j.job_id)) return false;
      seen.add(j.job_id);
      return true;
    }),
  }));
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One Telegram HTML message per batch of at most ALERT_BATCH jobs of one group: [text, the jobs it covers]. */
export function groupMessages(g: AlertGroup, webAppUrl: string): [string, FollowJob[]][] {
  return chunk(g.jobs).map((batch): [string, FollowJob[]] => {
    const n = batch.length;
    const head = g.kind === 'company'
      ? `<b>${n} new job${n === 1 ? '' : 's'} at ${esc(cut(g.label, 80))}</b>`
      : `<b>${n} new job${n === 1 ? '' : 's'} for “${esc(cut(g.label, 80))}”</b>`;
    const lines = batch.map((j) => {
      const where = [g.kind === 'search' ? cut(j.company, 50) : '', j.location ? cut(j.location, 50) : ''].filter(Boolean).join(' · ');
      return `<a href="${esc(`${webAppUrl}/jobs/${j.job_id}`)}">${esc(cut(j.title, 90))}</a>${where ? ` · ${esc(where)}` : ''}`;
    });
    return [[head, ...lines].join('\n'), batch];
  });
}

// ---------------------------------------------------------------- saved search -> SQL on jobs

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
/** Comma-separated words of a saved value (a string or a list), cleaned as GET /v1/jobs cleans them. */
const words = (v: unknown) => (Array.isArray(v) ? v.join(',') : str(v)).split(',').map((t) => t.replace(/\0/g, '').toWellFormed().trim()).filter(Boolean);
const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map(str).filter(Boolean);
const escapeLike = (s: string) => s.replace(/[%_\\]/g, '\\$&');
const locationRe = (t: string) => `(^|\\W)${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`;

/**
 * The conditions on `jobs` of a saved search (the keys of src/saas/searches.ts), `$n` placeholders from `start`, ANDed,
 * to be combined with a created_at window by the caller. null when the search has nothing that narrows jobs (it would
 * alert on every new job). Same meaning as GET /v1/jobs for q (+ match=any), nl, company, exclude, country, workplace_type,
 * location (city), job_category, seniority, employment_type, ats_provider, yoe_min/yoe_max, cities, skills.
 * The words (q, the nl leftovers and skills, as in the search route) go through the SAME where-builder as the search (search/rank.ts
 * buildPlan + textCond): every word must be hit (by itself, a synonym or its city) in the job's text, so an alert matches the jobs a
 * search lists first. Only the legacy `match=any` ORs them. Partial matches (some of the words), which a thin search appends below
 * the full ones, are not alerted. `skills` is a search word, not a filter.
 * ponytail: country has no India location-text fallback, cities has no unenriched-job fallback, salary/notice/
 * company_type/posted_within_days are ignored; a search leaning on those alerts a little late or loose. Port them if it matters.
 */
export function searchWhere(params: Record<string, unknown>, start = 1): { sql: string; args: unknown[] } | null {
  const args: unknown[] = [];
  const p = (v: unknown) => `$${start + args.push(v) - 1}`;
  const conds: string[] = [];
  const nl = str(params.nl) ? parseQuery(str(params.nl).slice(0, 300)) : null;
  const f = nl?.filters ?? {};

  const plan = buildPlan(words(params.q).slice(0, 5), [...words(nl?.text), ...(f.skills ?? []), ...words(params.skills)].slice(0, 8));
  if (plan.units.length) {
    const c = textCond(plan, plan.units.map((_, i) => i), str(params.match) === 'any' ? 'any' : 'all');
    let i = 0;
    conds.push(c.sql.replace(/\?/g, () => p(c.params[i++]))); // rank.ts binds with `?`
  }
  if (str(params.company)) conds.push(`LOWER(company) LIKE ${p(`%${escapeLike(str(params.company).toLowerCase())}%`)}`);
  const exclude = list(params.exclude).filter((t) => t.length >= 2).slice(0, 10);
  if (exclude.length) conds.push(`NOT (${exclude.map((t) => `title ILIKE ${p(`%${escapeLike(t)}%`)}`).join(' OR ')})`);

  const wt = str(params.workplace_type).toLowerCase() || f.workplace || '';
  if (['onsite', 'hybrid', 'remote'].includes(wt)) conds.push(`workplace_type = ${p(wt)}`);
  const countries = list(params.country).map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)).slice(0, 10);
  if (!countries.length && f.country) countries.push(f.country);
  if (countries.length) conds.push(`country_code = ANY(${p(countries)}::text[])`);
  const city = str(params.location).split(',')[0].trim();
  if (city && !/^(india|in)$/i.test(city)) conds.push(`location ~* ${p(locationRe(city))}`);
  const cities = list(params.cities).length ? list(params.cities) : f.cities ?? [];
  if (cities.length) conds.push(`cities && ${p(cities.slice(0, 20))}::text[]`);

  const toList = (v: unknown): string[] => {
    if (!v) return [];
    if (Array.isArray(v)) return v.map(str).filter(Boolean);
    return str(v).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  };

  const rawCategories = list(params.job_category).length ? list(params.job_category) : toList(f.job_category);
  const categories = [...new Set(rawCategories.map((c) => c.trim().toLowerCase().replace(/[ -]/g, '_')).filter((c) => /^[a-z_]{1,32}$/.test(c)))].slice(0, 8).sort();
  if (categories.length) conds.push(`job_category = ANY(${p(categories)}::text[])`);

  const rawSeniorities = list(params.seniority).length ? list(params.seniority) : toList(f.seniority);
  const seniorities = [...new Set(rawSeniorities.map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z_]{1,32}$/.test(s)))].slice(0, 8).sort();
  if (seniorities.length) conds.push(`seniority = ANY(${p(seniorities)}::text[])`);
  const employment = str(params.employment_type).toLowerCase() || f.employment_type || '';
  if (employment) conds.push(`employment_type = ${p(employment)}`);
  if (str(params.ats_provider)) conds.push(`ats_provider = ${p(str(params.ats_provider).toLowerCase())}`);

  const hasYoe = params.yoe_min != null || params.yoe_max != null || f.yoe_min !== undefined || f.yoe_max !== undefined;
  if (hasYoe) {
    const yMin = Number(params.yoe_min ?? f.yoe_min ?? 0), yMax = Number(params.yoe_max ?? f.yoe_max ?? 1000);
    conds.push(`(yoe_min IS NULL OR yoe_min <= ${p(Number.isFinite(yMax) ? yMax : 1000)}) AND (yoe_max IS NULL OR yoe_max >= ${p(Number.isFinite(yMin) ? yMin : 0)})`);
  }
  return conds.length ? { sql: conds.join(' AND '), args } : null;
}
