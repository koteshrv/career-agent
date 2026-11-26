import { DB } from '../db';
import { withGroupInfo, JOB_FLAG_COLUMNS } from '../groups';
import { payCond, noticeCond } from '../search/pay';
import { citiesCond, locationPattern } from '../search/rank';
import { companyPrefixKeys } from '../companyName';
import { loadCompanyIndex, type JobSearch, type SearchResult } from '../app';
import type { MeiliClient } from './client';
import { buildMeiliFilter, buildMeiliQuery } from './filter';
import { shapeFacets } from '../search/facets';

export const EXCERPT_CHARS = 240;

export const CARD_META = `jsonb_strip_nulls(jsonb_build_object(${[
  'seniority', 'yoe_min', 'yoe_max', 'salary_min', 'salary_max', 'currency', 'salary_period', 'notice_period_days',
  'requirements_summary', 'tech_stack', 'required_skills', 'remote_policy', 'cities', 'site_fields',
].map((k) => `'${k}', m.structured_metadata->'${k}'`).join(', ')}))`;

/** Meilisearch window per post-filter round, and how many rounds before giving up on filling a page. */
const POSTFILTER_ROUNDS = 4;
const POSTFILTER_MAX_WINDOW = 1000;
/** sort=recent with text: Meilisearch ranks `sort` only after relevance, so take the relevant pool and date-sort it here. */
const RECENT_POOL = 1000;
type RecentHit = { id: string; posted?: number; _rankingScoreDetails?: { exactness?: { matchType?: string; matchingWords?: number; maxMatchingWords?: number } } };
type MeiliHits = Awaited<ReturnType<typeof MeiliClient.prototype.search<RecentHit>>>;
/** A hit whose query words all match whole words somewhere (not only as a prefix: `cred` in `credit`). Relevance ranks prefix hits
 * after exact ones, but a date sort would interleave them, so they leave the pool. No details (older Meilisearch): kept. */
export const exactWordsHit = (h: RecentHit) => {
  const e = h._rankingScoreDetails?.exactness;
  return !e || e.matchType !== 'noExactMatch' || (e.matchingWords ?? 0) >= (e.maxMatchingWords ?? 1);
};

export async function meiliSearchJobs(
  client: MeiliClient,
  search: JobSearch,
  dbReader = DB,
  indexOverride?: string
): Promise<SearchResult> {
  const { limit, offset, sort, includeExcerpt = false, pref = {} } = search;
  const q = buildMeiliQuery(search);
  const { nlf = {}, atsProvider, city } = search;
  const includeUnstated = search.includeUnstated !== false;

  // `company=` is exact key OR name prefix (as jobFilter); Meilisearch has no prefix filter, so list the matching keys.
  let companyKeys: string[] | undefined;
  if (search.company?.trim()) {
    try {
      companyKeys = companyPrefixKeys((await loadCompanyIndex()).companies.map((c) => c.name), search.company);
    } catch { /* exact key only */ }
  }
  // Named cities admit jobs with no cities yet; Postgres then applies the location-text arm (citiesCond).
  const cityText = Boolean(nlf.cities?.some((c) => c !== 'No city listed')) && !nlf.cities!.includes('No city listed');
  const filter = buildMeiliFilter(search, { nullCountryIsIndia: !indexOverride, cityTextFallback: cityText, companyKeys });
  // With text, the Meilisearch `sort` rule only breaks relevance ties (it cannot move earlier without undoing the CRED exactness fix).
  const byDate = sort === 'recent' && q.trim() !== '';
  const sortParam = sort === 'recent' && !byDate ? ['posted:desc'] : [];
  let pool: string[] | undefined, poolHits = 0;

  // Leftover Postgres filters that cannot live in Meilisearch
  const leftoverWhere: string[] = [];
  const leftoverParams: any[] = [];

  if (nlf.salary_lpa_min !== undefined || nlf.salary_lpa_max !== undefined) {
    const pay = payCond(nlf.salary_lpa_min, nlf.salary_lpa_max, includeUnstated);
    leftoverWhere.push(pay.sql);
    leftoverParams.push(...pay.params);
  }
  if (nlf.notice_max_days !== undefined) {
    const n = noticeCond(nlf.notice_max_days, includeUnstated);
    leftoverWhere.push(n.sql);
    leftoverParams.push(...n.params);
  }
  if (atsProvider) {
    leftoverWhere.push('m.ats_provider = ?');
    leftoverParams.push(atsProvider);
  }
  if (city) {
    leftoverWhere.push(`(m.location ~* ? OR (m.workplace_type = 'remote' AND m.location IS NULL))`);
    leftoverParams.push(locationPattern(city));
  }
  if (cityText) {
    const c = citiesCond(nlf.cities!, Boolean(nlf.remote && !nlf.workplace));
    leftoverWhere.push(c.sql.replace(/\b(cities|location|workplace_type)\b/g, 'm.$1'));
    leftoverParams.push(...c.params);
  }

  const hasLeftover = leftoverWhere.length > 0;
  // With post-filters, scan Meilisearch in windows until the page (plus one row, for has_more) is filled or the hits run out.
  const need = offset + limit + 1;
  const window = hasLeftover ? Math.min(POSTFILTER_MAX_WINDOW, Math.max(need * 3, 100)) : limit + 1;

  const askSector = offset === 0 && (
    (search.qTerms && search.qTerms.length > 0) ||
    (search.softTerms && search.softTerms.length > 0) ||
    (search.sector && search.sector.length > 0)
  );
  // Opt-in (`facets=`), first page only: each facet is one more count pass over the matches, so only what was asked for.
  const facetNames = [...new Set([...(askSector ? ['sector'] : []), ...(offset === 0 ? search.facets ?? [] : [])])];

  const excerptCols = includeExcerpt
    ? `LEFT(COALESCE(m.cleaned_description, m.raw_description), ${EXCERPT_CHARS}) AS excerpt, m.structured_metadata`
    : `${CARD_META} AS structured_metadata`;
  const hydrate = async (ids: string[]) => {
    let hydrateSql = `
    SELECT m.id, m.group_id, m.company, m.title, m.location, m.workplace_type, m.country_code, m.employment_type,
           COALESCE(m.apply_url, m.url) AS url, COALESCE(m.posted_at, m.created_at) AS posted_at, ${JOB_FLAG_COLUMNS('m.')}, ${excerptCols}
    FROM jobs m
    WHERE m.id = ANY(?::uuid[])${indexOverride ? " AND m.status = 'active' AND m.is_flagged = false AND m.hidden_reason IS NULL" : ''}
  `;
    const hydrateParams: any[] = [ids];
    if (hasLeftover) {
      hydrateSql += ` AND ${leftoverWhere.join(' AND ')}`;
      hydrateParams.push(...leftoverParams);
    }
    const dbRes = await dbReader.read(hydrateSql).bind(...hydrateParams).all();
    const cardById = new Map<string, any>(dbRes.results.map((r: any) => [r.id, r]));
    // Preserve Meilisearch candidate ordering!
    return ids.map((id) => cardById.get(id)).filter(Boolean);
  };

  let firstRes: MeiliHits | null = null;
  let kept: any[] = [];
  let scanned = 0;
  let exhausted = false;
  for (let round = 0; round < (hasLeftover ? POSTFILTER_ROUNDS : 1); round++) {
    const start = hasLeftover ? scanned : offset;
    const fetched = byDate && round > 0 ? undefined : await client.search<RecentHit>(indexOverride || process.env.MEILI_SEARCH_INDEX || client.index, {
      q,
      filter: filter || undefined,
      sort: sortParam.length ? sortParam : undefined,
      limit: byDate ? RECENT_POOL : window,
      offset: byDate ? 0 : start,
      attributesToRetrieve: byDate ? ['id', 'posted'] : ['id'],
      matchingStrategy: 'last',
      showRankingScoreDetails: byDate || undefined,
      facets: round === 0 && facetNames.length ? facetNames : undefined,
      attributesToSearchOn: search.titleOnly ? ['title'] : undefined,
    });
    if (byDate && fetched) poolHits = fetched.hits.length;
    if (byDate && fetched) pool = fetched.hits.filter(exactWordsHit).sort((a, b) => (b.posted ?? 0) - (a.posted ?? 0)).map((h) => h.id);
    const res: MeiliHits = fetched ?? firstRes!;
    firstRes ??= res;
    const ids = byDate ? pool!.slice(start, start + window) : res.hits.map((h) => h.id);
    scanned += ids.length;
    if (ids.length) kept.push(...(await hydrate(ids)));
    exhausted = ids.length < window || (!byDate && res.estimatedTotalHits !== undefined && scanned >= res.estimatedTotalHits);
    if (exhausted || kept.length >= need) break;
  }
  const meiliRes = firstRes!;

  const shaped = shapeFacets(meiliRes.facetDistribution, facetNames);
  const facets = Object.keys(shaped).length ? { facets: shaped } : {};

  if (scanned === 0) {
    return {
      rows: [],
      total: 0,
      total_estimated: true,
      search_ms: meiliRes.processingTimeMs,
      search: {
        mode: 'none',
        terms: [],
        expanded: [],
        suggestions: [],
      },
      ...facets,
    };
  }

  let orderedRows = kept;
  if (hasLeftover) {
    orderedRows = kept.slice(offset, offset + limit + 1);
  }

  const rows = await withGroupInfo(orderedRows, pref);
  // Post-filtered: Meilisearch's count is of rows the filters have not seen. Exact when every hit was scanned; otherwise the
  // survivors so far, scaled by the share of scanned hits that survived (an estimate, flagged).
  // byDate: a full pool stands for Meilisearch's count, scaled by the share the exact-word filter kept; only the pool is pageable (`depth`).
  const meiliCount = meiliRes.estimatedTotalHits ?? meiliRes.totalHits ?? rows.length;
  const meiliTotal = !byDate ? meiliCount : poolHits < RECENT_POOL ? pool!.length : Math.max(pool!.length, Math.round(meiliCount * (pool!.length / poolHits)));
  const total = !hasLeftover ? meiliTotal : exhausted ? kept.length : Math.max(kept.length, Math.round(meiliTotal * (kept.length / scanned)));

  return {
    rows,
    total,
    ...(!hasLeftover || !exhausted ? { total_estimated: true } : {}),
    ...(byDate ? { depth: pool!.length } : {}),
    search_ms: meiliRes.processingTimeMs,
    search: {
      mode: rows.length > 0 ? 'all' : 'none',
      terms: [],
      expanded: [],
      suggestions: [],
    },
    ...facets,
  };
}
