import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { config } from './config';
import { pool, readPool, bgPool } from './db';
import { cronAuthorized } from './saas/matching';
import { recordCron } from './cronRuns';
import { redis } from './redis';
import { buildCompanyAbout, toCompanySlug } from './companyAbout';
import { companyBase } from './companyName';
import { isMeiliEnabled, getMeiliClient } from './meili';

/**
 * Public aggregate stats. Everything heavy happens in rollupStats() (cron, one transaction, into stats_snapshot);
 * requests only read a row, except /v1/stats/explore, which is live but bounded (3 s timeout, 2 at once, Redis-cached).
 * Rollup shape borrowed from freehire's cmd/rollup-stats (MIT): rewrite everything in one transaction so readers see
 * the old snapshot until commit.
 */

const VISIBLE = `status = 'active' AND is_flagged = false AND hidden_reason IS NULL`;
const BAND = `CASE WHEN yoe_min IS NULL THEN NULL WHEN yoe_min <= 1 THEN '0-1' WHEN yoe_min <= 4 THEN '2-4' WHEN yoe_min <= 8 THEN '5-8' WHEN yoe_min <= 14 THEN '9-14' ELSE '15+' END`;
const SLUG = `trim(both '-' from regexp_replace(company_key(company), '[^a-z0-9]+', '-', 'g'))`;
const ROLE = `lower(btrim(title))`;

/** Jobs with no parsable city (remote, state-only) fall under one name in the city facet instead of vanishing from it. */
const NO_CITY = 'No city listed';
/** facet name -> SQL yielding one key per (job, value); unnested for arrays. */
const DIMS: Record<string, string> = {
  country: 'country_code',
  city: `unnest(COALESCE(cities, ARRAY['${NO_CITY}']))`,
  category: 'job_category',
  skill: 'unnest(skills)',
  seniority: 'seniority',
  work_mode: 'workplace_type',
  experience: BAND,
};
/** facet name -> WHERE predicate over one bound array parameter. */
const FILTERS: Record<string, string> = {
  country: 'country_code = ANY($N::text[])',
  city: `COALESCE(cities, ARRAY['${NO_CITY}']) && $N::text[]`,
  category: 'job_category = ANY($N::text[])',
  skill: 'skills && $N::text[]',
  seniority: 'seniority = ANY($N::text[])',
  work_mode: 'workplace_type = ANY($N::text[])',
  experience: `(${BAND}) = ANY($N::text[])`,
};

const topSql = (key: string, rel: string, where: string, n: number) =>
  `SELECT k AS key, count(*)::int AS count FROM (SELECT ${key} AS k FROM ${rel} WHERE ${where}) t WHERE k IS NOT NULL AND k <> '' GROUP BY k ORDER BY count DESC, k LIMIT ${n}`;

type Client = { query: (q: string, p?: unknown[]) => Promise<{ rows: any[] }> };

/** Per-entity top-n lists: rows of (e, k, c) for every entity in `ents`, n keys each, from relation `rel`. */
async function perEntity(c: Client, rel: string, ent: string, ents: string[], dims: Record<string, [string, number, string?]>) {
  const out = new Map<string, Record<string, { key: string; count: number }[]>>();
  for (const [name, [expr, n, extra]] of Object.entries(dims)) {
    const { rows } = await c.query(
      `SELECT e, k, c FROM (SELECT e, k, c, row_number() OVER (PARTITION BY e ORDER BY c DESC, k) rn
         FROM (SELECT e, k, count(*)::int c FROM (SELECT ${ent} AS e, ${expr} AS k FROM ${rel} WHERE ${ent} = ANY($1::text[])) t
               WHERE k IS NOT NULL AND k <> '' ${extra ?? ''} GROUP BY e, k) g) r WHERE rn <= ${n}`,
      [ents]
    );
    for (const r of rows) {
      const o = out.get(r.e) ?? {};
      (o[name] ??= []).push({ key: r.k, count: r.c });
      out.set(r.e, o);
    }
  }
  return out;
}


export interface SectorStatsData {
  by_sector: { key: string; count: number }[];
  government_jobs: number;
  banking_jobs: number;
  sectors: Record<string, number>;
}

export async function fetchSectorStats(country?: string): Promise<SectorStatsData | null> {
  if (!isMeiliEnabled()) return null;
  const normalizedCountry = country ? country.trim().toUpperCase() : undefined;
  const cacheKey = `stats:sectors:${normalizedCountry ?? "all"}`;

  try {
    const hit = await redis.get(cacheKey).catch(() => null);
    if (hit) {
      return JSON.parse(hit) as SectorStatsData;
    }

    const client = getMeiliClient();
    const filter = normalizedCountry ? `country = "${normalizedCountry}"` : undefined;
    const res = await client.search(client.index, {
      q: "",
      limit: 0,
      facets: ["sector"],
      filter,
    });

    const dist = res.facetDistribution?.sector ?? {};
    const by_sector = Object.entries(dist)
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count);

    const government_jobs = dist.government ?? 0;
    const banking_jobs = dist.banking ?? 0;
    const sectors: Record<string, number> = { ...dist };

    const data: SectorStatsData = {
      by_sector,
      government_jobs,
      banking_jobs,
      sectors,
    };

    await redis.set(cacheKey, JSON.stringify(data), "EX", 3600).catch(() => undefined);
    return data;
  } catch {
    return null;
  }
}

/** Rebuilds every stats_snapshot key. Cron only: scans the whole visible table a few dozen times. */
export async function rollupStats(): Promise<{ keys: number }> {
  const client = await bgPool.connect();
  const data = new Map<string, unknown>();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = '600s'`); // this run only; the pool's default stays 10 s
    await client.query(
      `CREATE TEMP TABLE v ON COMMIT DROP AS
         SELECT ${SLUG} AS slug, company_base(company) AS company, ${ROLE} AS role, job_category, seniority, yoe_min, workplace_type, skills, cities, country_code, created_at, ats_provider, last_verified_at
         FROM jobs WHERE ${VISIBLE}`
    );
    const q = async (sql: string) => (await client.query(sql)).rows;
    const top = (dim: string, n: number) => q(topSql(DIMS[dim], '(SELECT *, ' + BAND + ' AS band FROM v) x', 'true', n));
    const [tot] = await q(`SELECT count(*)::int jobs, count(DISTINCT NULLIF(slug, ''))::int companies, count(DISTINCT ats_provider)::int sources, max(last_verified_at) last_pull,
      count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int added_24h, count(*) FILTER (WHERE created_at >= now() - interval '1 hour')::int added_1h,
      count(*) FILTER (WHERE cities IS NULL)::int no_city FROM v`);
    const [{ closed_24h }] = await q(`SELECT count(*)::int closed_24h FROM jobs WHERE status = 'expired' AND updated_at >= now() - interval '24 hours'`);
    const dims: Record<string, { key: string; count: number }[]> = {};
    for (const d of Object.keys(DIMS)) dims[d] = await top(d, 30);
    const added = await q(`SELECT to_char(d, 'YYYY-MM-DD') date, count(*)::int count FROM (SELECT created_at::date d FROM v WHERE created_at >= now() - interval '30 days') t GROUP BY d ORDER BY d`);
    const updated_at = new Date().toISOString();
    const sectorStats = await fetchSectorStats();
    data.set('overview', {
      jobs: tot.jobs, companies: tot.companies, sources: tot.sources, added_24h: tot.added_24h, closed_24h, added_1h: tot.added_1h, updated_at,
      by_city: dims.city.filter((r: { key: string }) => r.key !== NO_CITY), by_category: dims.category, by_skill: dims.skill, by_seniority: dims.seniority,
      by_country: dims.country, by_work_mode: dims.work_mode, by_experience: dims.experience, added_last_30d: added,
      ...(sectorStats ?? {}),
    });
    data.set('explore', {
      total: tot.jobs,
      unspecified: { city: tot.no_city }, // jobs with no city: also a row named 'No city listed' in facets.city (older builds); newer ones drop it from the ranked list
      facets: Object.fromEntries(Object.entries(dims).map(([k, rows]) => [k, rows.slice(0, 20)])),
    });
    data.set('status', { last_pull_at: tot.last_pull ? new Date(tot.last_pull).toISOString() : null });

    // Companies: top 2000 by jobs get a detail page; /v1/stats/companies lists the first `limit` of them.
    const comps = await q(`SELECT slug, max(company) name, count(*)::int jobs FROM v WHERE slug <> '' GROUP BY slug ORDER BY jobs DESC, slug LIMIT 2000`);
    data.set('companies', comps);
    const cd = await perEntity(client, 'v', 'slug', comps.map((r: any) => r.slug), {
      top_skills: ['unnest(skills)', 10], top_cities: ['unnest(cities)', 10], top_roles: ['role', 10],
      by_category: ['job_category', 30], by_seniority: ['seniority', 30],
    });
    for (const c of comps) {
      const d = cd.get(c.slug) ?? {};
      const about = buildCompanyAbout({
        name: c.name,
        slug: c.slug,
        jobs: c.jobs,
        top_skills: d.top_skills ?? [],
        top_cities: d.top_cities ?? [],
        roles: d.top_roles ?? [],
        categories: d.by_category ?? [],
        seniorities: d.by_seniority ?? [],
      });
      data.set(`company:${c.slug}`, {
        name: c.name,
        slug: c.slug,
        jobs: c.jobs,
        top_skills: d.top_skills ?? [],
        top_cities: d.top_cities ?? [],
        top_roles: d.top_roles ?? [],
        by_category: d.by_category ?? [],
        by_seniority: d.by_seniority ?? [],
        about: about.about,
        about_source: about.source,
      });
    }

    // Skills: top 200, detail for those with 5+ jobs.
    const skills = await q(`SELECT s skill, count(*)::int jobs FROM (SELECT unnest(skills) s FROM v) t WHERE s <> '' GROUP BY s ORDER BY jobs DESC, s LIMIT 200`);
    data.set('skills', skills);
    await client.query(`CREATE TEMP TABLE vs ON COMMIT DROP AS SELECT s AS skill, company, cities, seniority, skills FROM (SELECT unnest(skills) s, company, cities, seniority, skills FROM v) t WHERE s = ANY($1::text[])`, [skills.map((s: any) => s.skill)]);
    const sd = await perEntity(client, 'vs', 'skill', skills.map((s: any) => s.skill), {
      related_skills: ['unnest(skills)', 10, 'AND k <> e'], top_companies: ['company', 10], top_cities: ['unnest(cities)', 10], by_seniority: ['seniority', 30],
    });
    for (const s of skills) {
      if (s.jobs < 5) continue;
      const d = sd.get(s.skill) ?? {};
      data.set(`skill:${s.skill.toLowerCase()}`, { skill: s.skill, jobs: s.jobs, related_skills: d.related_skills ?? [], top_companies: d.top_companies ?? [], top_cities: d.top_cities ?? [], by_seniority: d.by_seniority ?? [] });
    }

    // Sectors: every job_category.
    const cats = await q(`SELECT job_category category, count(*)::int jobs FROM v WHERE job_category IS NOT NULL GROUP BY 1`);
    const kd = await perEntity(client, 'v', 'job_category', cats.map((r: any) => r.category), {
      top_skills: ['unnest(skills)', 15], top_roles: ['role', 15], top_companies: ['company', 15], top_cities: ['unnest(cities)', 15],
    });
    for (const c of cats) {
      const d = kd.get(c.category) ?? {};
      data.set(`sector:${c.category.toLowerCase()}`, { category: c.category, jobs: c.jobs, top_skills: d.top_skills ?? [], top_roles: d.top_roles ?? [], top_companies: d.top_companies ?? [], top_cities: d.top_cities ?? [] });
    }

    const keys = [...data.keys()];
    await client.query(`DELETE FROM stats_snapshot WHERE key <> ALL($1::text[])`, [keys]);
    await client.query(
      `INSERT INTO stats_snapshot (key, data, updated_at) SELECT k, d::jsonb, now() FROM unnest($1::text[], $2::text[]) AS t(k, d)
       ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [keys, keys.map((k) => JSON.stringify(data.get(k)))]
    );
    await client.query('COMMIT');
    return { keys: keys.length };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export async function snap<T = any>(key: string): Promise<{ data: T; updated_at: Date } | null> {
  const { rows } = await readPool.query('SELECT data, updated_at FROM stats_snapshot WHERE key = $1', [key]);
  return rows[0] ?? null;
}

const EXPLORE_TIMEOUT_MS = 3000;
const EXPLORE_CONCURRENCY = 2;
let exploreRunning = 0;

/** Normalised filters: known names only, values trimmed, de-duplicated and sorted, so equal sets share a cache key. */
export function normaliseFilters(query: Record<string, unknown>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const name of Object.keys(FILTERS)) {
    const raw = query[name];
    const vals = [...new Set((Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map((v) => String(v).trim()).filter(Boolean))].sort().slice(0, 10);
    if (vals.length) out[name] = vals;
  }
  return out;
}

async function liveExplore(filters: Record<string, string[]>) {
  const params: unknown[] = [];
  const preds = [VISIBLE];
  for (const [name, vals] of Object.entries(filters)) {
    params.push(vals);
    preds.push(FILTERS[name].replace('$N', `$${params.length}`));
  }
  const where = preds.join(' AND ');
  const client = await readPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${EXPLORE_TIMEOUT_MS}`);
    const total = (await client.query(`SELECT count(*)::int n FROM jobs WHERE ${where}`, params)).rows[0].n;
    const facets: Record<string, unknown> = {};
    for (const d of Object.keys(DIMS)) facets[d] = (await client.query(topSql(DIMS[d], `(SELECT *, ${BAND} AS band FROM jobs) j`, where, 20), params)).rows;
    const noCity = (await client.query(`SELECT count(*)::int n FROM jobs WHERE ${where} AND cities IS NULL`, params)).rows[0].n;
    await client.query('COMMIT');
    return { total, unspecified: { city: noCity }, facets };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

async function loadCompanyFacts(companyName: string) {
  let realDesc: { about: string; source: string } | null = null;
  try {
    const { rows } = await readPool.query('SELECT about, source FROM company_about WHERE company_key = $1 LIMIT 1', [toCompanySlug(companyName)]);
    if (rows.length && rows[0].about) {
      realDesc = { about: rows[0].about, source: rows[0].source || 'company_about' };
    }
  } catch {
    // company_about table may not exist
  }

  const { rows } = await readPool.query(
    `SELECT 
       count(*) FILTER (WHERE posted_at >= now() - interval '30 days' OR (posted_at IS NULL AND created_at >= now() - interval '30 days'))::int AS recent_30d,
       jsonb_object_agg(COALESCE(workplace_type, 'unspecified'), wp_count) AS workplace_mix,
       array_agg(DISTINCT ats_provider) FILTER (WHERE ats_provider IS NOT NULL) AS boards,
       array_agg(DISTINCT location) FILTER (WHERE location IS NOT NULL) AS locations,
       mode() WITHIN GROUP (ORDER BY country_code) AS country_code,
       min((structured_metadata->>'salary_min')::numeric) AS salary_min,
       max((structured_metadata->>'salary_max')::numeric) AS salary_max,
       mode() WITHIN GROUP (ORDER BY structured_metadata->>'currency') AS currency,
       mode() WITHIN GROUP (ORDER BY structured_metadata->>'salary_period') AS salary_period
     FROM (
       SELECT workplace_type, ats_provider, location, country_code, posted_at, created_at, structured_metadata,
              count(*) OVER (PARTITION BY workplace_type) AS wp_count
       FROM jobs
       WHERE company_key(company) = company_key($1)
         AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL
     ) t`,
    [companyName]
  );
  const r = rows[0] || {};
  return {
    locations: Array.isArray(r.locations) ? r.locations.slice(0, 3) : [],
    country_code: r.country_code || undefined,
    workplace_mix: r.workplace_mix || {},
    boards: Array.isArray(r.boards) ? r.boards : [],
    salary_min: r.salary_min != null ? Number(r.salary_min) : null,
    salary_max: r.salary_max != null ? Number(r.salary_max) : null,
    currency: r.currency || null,
    salary_period: r.salary_period || null,
    recent_30d: r.recent_30d || 0,
    real_description: realDesc?.about ?? null,
    real_source: realDesc?.source ?? null,
  };
}

async function loadCompanyFromJobs(slug: string): Promise<Record<string, any> | null> {
  const nameCandidate = slug.replace(/-/g, ' ');
  let { rows: nameRows } = await readPool.query(
    `SELECT company_base(mode() WITHIN GROUP (ORDER BY TRIM(company) COLLATE "C")) AS name, count(*)::int AS count
     FROM jobs
     WHERE company_key(company) = company_key($1)
       AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL`,
    [nameCandidate]
  );

  let canonicalName = (nameRows[0]?.count > 0 && nameRows[0]?.name) ? nameRows[0].name : '';

  if (!canonicalName) {
    const pattern = `%${slug.replace(/-/g, '%')}%`;
    const trigram = await readPool.query(
      `SELECT DISTINCT company
       FROM jobs
       WHERE lower(company) LIKE $1
         AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL
       LIMIT 20`,
      [pattern]
    );
    const matched = trigram.rows.find((r: any) => toCompanySlug(r.company) === slug);
    if (matched) {
      canonicalName = companyBase(matched.company);
    }
  }

  if (!canonicalName) return null;

  const { rows: jobRows } = await readPool.query(
    `SELECT id, title, workplace_type, location, country_code, cities, skills, seniority, job_category,
            ats_provider, posted_at, created_at,
            structured_metadata->>'salary_min' AS sal_min,
            structured_metadata->>'salary_max' AS sal_max,
            structured_metadata->>'currency' AS currency,
            structured_metadata->>'salary_period' AS salary_period
     FROM jobs
     WHERE company_key(company) = company_key($1)
       AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL
     ORDER BY posted_at DESC NULLS LAST, created_at DESC
     LIMIT 200`,
    [canonicalName]
  );

  if (!jobRows.length) return null;

  const skillCounts = new Map<string, number>();
  const cityCounts = new Map<string, number>();
  const roleCounts = new Map<string, number>();
  const catCounts = new Map<string, number>();
  const senCounts = new Map<string, number>();
  const wpCounts: Record<string, number> = {};
  const boardSet = new Set<string>();
  const locationSet = new Set<string>();
  let recent30d = 0;
  let salMin: number | null = null;
  let salMax: number | null = null;
  let salCurr: string | null = null;
  let salPeriod: string | null = null;

  const thirtyDaysAgo = Date.now() - 30 * 86400000;

  for (const j of jobRows) {
    if (j.title) {
      const t = j.title.trim().toLowerCase();
      roleCounts.set(t, (roleCounts.get(t) || 0) + 1);
    }
    if (Array.isArray(j.cities)) {
      for (const c of j.cities) {
        if (c && typeof c === 'string') {
          cityCounts.set(c, (cityCounts.get(c) || 0) + 1);
        }
      }
    }
    if (j.location) {
      locationSet.add(j.location.trim());
    }
    if (Array.isArray(j.skills)) {
      for (const s of j.skills) {
        if (s && typeof s === 'string') {
          skillCounts.set(s, (skillCounts.get(s) || 0) + 1);
        }
      }
    }
    if (j.job_category) {
      catCounts.set(j.job_category, (catCounts.get(j.job_category) || 0) + 1);
    }
    if (j.seniority) {
      senCounts.set(j.seniority, (senCounts.get(j.seniority) || 0) + 1);
    }
    if (j.workplace_type) {
      wpCounts[j.workplace_type] = (wpCounts[j.workplace_type] || 0) + 1;
    }
    if (j.ats_provider) {
      boardSet.add(j.ats_provider);
    }
    const postTime = j.posted_at ? new Date(j.posted_at).getTime() : j.created_at ? new Date(j.created_at).getTime() : 0;
    if (postTime >= thirtyDaysAgo) {
      recent30d++;
    }
    if (j.sal_min != null && !isNaN(Number(j.sal_min))) {
      const val = Number(j.sal_min);
      salMin = salMin == null ? val : Math.min(salMin, val);
    }
    if (j.sal_max != null && !isNaN(Number(j.sal_max))) {
      const val = Number(j.sal_max);
      salMax = salMax == null ? val : Math.max(salMax, val);
    }
    if (j.currency && !salCurr) salCurr = j.currency;
    if (j.salary_period && !salPeriod) salPeriod = j.salary_period;
  }

  const mapToSortedKC = (m: Map<string, number>, max = 10) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, max)
      .map(([key, count]) => ({ key, count }));

  const topSkills = mapToSortedKC(skillCounts, 10);
  const topCities = mapToSortedKC(cityCounts, 10);
  const topRoles = mapToSortedKC(roleCounts, 10);
  const byCategory = mapToSortedKC(catCounts, 30);
  const bySeniority = mapToSortedKC(senCounts, 30);

  let realDesc: { about: string; source: string } | null = null;
  try {
    const { rows } = await readPool.query('SELECT about, source FROM company_about WHERE company_key = $1 LIMIT 1', [slug]);
    if (rows.length && rows[0].about) {
      realDesc = { about: rows[0].about, source: rows[0].source || 'company_about' };
    }
  } catch {}

  const about = buildCompanyAbout({
    name: canonicalName,
    slug,
    jobs: jobRows.length,
    cities: topCities,
    locations: [...locationSet],
    roles: topRoles,
    categories: byCategory,
    skills: topSkills,
    seniorities: bySeniority,
    workplace_mix: wpCounts,
    boards: [...boardSet],
    salary_min: salMin,
    salary_max: salMax,
    currency: salCurr,
    salary_period: salPeriod,
    recent_30d: recent30d,
    real_description: realDesc?.about ?? null,
    real_source: realDesc?.source ?? null,
  });

  return {
    name: canonicalName,
    slug,
    jobs: jobRows.length,
    top_skills: topSkills,
    top_cities: topCities,
    top_roles: topRoles,
    by_category: byCategory,
    by_seniority: bySeniority,
    about: about.about,
    about_source: about.source,
  };
}

export async function getCompanyDetail(slug: string): Promise<Record<string, any> | null> {
  const normSlug = slug.trim().toLowerCase();
  if (!normSlug) return null;

  const cacheKey = `stats:company:detail:${normSlug}`;
  try {
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  const s = await snap<Record<string, any>>(`company:${normSlug}`);
  let companyData: Record<string, any> | null = s?.data ? { ...s.data } : null;

  if (!companyData) {
    companyData = await loadCompanyFromJobs(normSlug);
    if (!companyData || companyData.jobs < 1) return null;
  } else if (!companyData.about) {
    const facts = await loadCompanyFacts(companyData.name);
    const about = buildCompanyAbout({
      name: companyData.name,
      slug: normSlug,
      jobs: companyData.jobs,
      cities: companyData.top_cities,
      locations: facts.locations,
      country_code: facts.country_code,
      roles: companyData.top_roles,
      categories: companyData.by_category,
      skills: companyData.top_skills,
      seniorities: companyData.by_seniority,
      workplace_mix: facts.workplace_mix,
      boards: facts.boards,
      salary_min: facts.salary_min,
      salary_max: facts.salary_max,
      currency: facts.currency,
      salary_period: facts.salary_period,
      recent_30d: facts.recent_30d,
      real_description: facts.real_description,
      real_source: facts.real_source,
    });
    companyData.about = about.about;
    companyData.about_source = about.source;
  }

  try {
    await redis.set(cacheKey, JSON.stringify(companyData), 'EX', 3600);
  } catch {}

  return companyData;
}

const PUBLIC = 'public, s-maxage=3600';
const EXPLORE_BUDGET = { bucket: 'stats-explore', max: 30, windowSecs: 60 };

export async function statsRoutes(app: FastifyInstance) {
  const send = (reply: FastifyReply, body: unknown, cache = PUBLIC) => reply.header('Cache-Control', cache).send(body);
  const notFound = (reply: FastifyReply) => reply.status(404).header('Cache-Control', 'public, s-maxage=300').send({ error: 'Not found' });
  const notReady = (reply: FastifyReply) => reply.status(503).header('Cache-Control', 'no-store').send({ error: 'Stats are not ready yet' });
  const lookup = async (reply: FastifyReply, key: string, minJobs = 1) => {
    const s = await snap(key);
    if (!s) return notFound(reply);
    if (typeof (s.data as any).jobs === 'number' && (s.data as any).jobs < minJobs) return notFound(reply);
    return send(reply, s.data);
  };
  const param = (v: unknown) => { try { return decodeURIComponent(String(v)).trim().toLowerCase(); } catch { return ''; } };

  app.post('/v1/cron/rollup-stats', async (request, reply) => {
    if (!cronAuthorized(request, reply)) return reply;
    try {
      return await recordCron('rollup-stats', () => rollupStats());
    } catch (err) {
      request.log.error({ err }, 'Stats rollup failed');
      return reply.status(500).send({ error: 'Rollup failed' });
    }
  });

  app.get('/v1/stats/overview', async (req, reply) => {
    const s = await snap('overview');
    if (!s) return notReady(reply);
    const country = typeof (req.query as any)?.country === 'string' ? (req.query as any).country : undefined;
    const sectorStats = await fetchSectorStats(country);
    const data = sectorStats ? { ...s.data, ...sectorStats } : s.data;
    return send(reply, data);
  });

  app.get('/v1/stats/explore', { config: { budget: EXPLORE_BUDGET } }, async (request, reply) => {
    const filters = normaliseFilters(request.query as Record<string, unknown>);
    if (!Object.keys(filters).length) {
      const s = await snap('explore');
      return s ? send(reply, s.data) : notReady(reply);
    }
    const key = 'stats:explore:' + crypto.createHash('sha1').update(JSON.stringify(filters)).digest('hex');
    const hit = await redis.get(key).catch(() => null);
    if (hit) return send(reply, JSON.parse(hit));
    const degraded = () => send(reply, { total: null, facets: null, degraded: true }, 'public, s-maxage=60');
    if (exploreRunning >= EXPLORE_CONCURRENCY) return degraded();
    exploreRunning++;
    try {
      const result = await liveExplore(filters);
      await redis.set(key, JSON.stringify(result), 'EX', 3600).catch(() => undefined);
      return send(reply, result);
    } catch (err) {
      request.log.warn({ err }, 'Explore query failed or timed out');
      return degraded();
    } finally {
      exploreRunning--;
    }
  });

  app.get('/v1/stats/companies', async (request, reply) => {
    const limit = Math.min(Math.max(parseInt(String((request.query as any).limit), 10) || 100, 1), 2000);
    const s = await snap<any[]>('companies');
    return s ? send(reply, s.data.slice(0, limit)) : notReady(reply);
  });
  app.get('/v1/stats/companies/:slug', async (request, reply) => {
    const slug = param((request.params as any).slug);
    if (!slug) return notFound(reply);
    const data = await getCompanyDetail(slug);
    if (!data || data.jobs < 1) return notFound(reply);
    return send(reply, data);
  });

  app.get('/v1/stats/skills', async (_req, reply) => {
    const s = await snap('skills');
    return s ? send(reply, s.data) : notReady(reply);
  });
  app.get('/v1/stats/skills/:skill', async (request, reply) => lookup(reply, `skill:${param((request.params as any).skill)}`, 5));
  app.get('/v1/stats/sectors/:category', async (request, reply) => lookup(reply, `sector:${param((request.params as any).category)}`));

  app.get('/v1/status', async (_req, reply) => {
    const [db, cache, st, ov] = await Promise.allSettled([readPool.query('SELECT 1'), redis.ping(), snap('status'), snap('overview')]);
    const up = db.status === 'fulfilled';
    const redisUp = cache.status === 'fulfilled';
    const usedPct = Math.round(((readPool.totalCount - readPool.idleCount) / (readPool === pool ? config.dbPoolMax : config.dbReadPoolMax)) * 100);
    return reply.status(up ? 200 : 503).header('Cache-Control', 'public, s-maxage=60').send({
      api: up && redisUp ? 'ok' : 'degraded',
      database: { up, pool_used_pct: usedPct },
      redis: { up: redisUp },
      last_pull_at: st.status === 'fulfilled' ? (st.value?.data as any)?.last_pull_at ?? null : null,
      snapshot_updated_at: ov.status === 'fulfilled' && ov.value ? new Date(ov.value.updated_at).toISOString() : null,
    });
  });
}
