import { DB } from '../db';
import { withGroupInfo, JOB_FLAG_COLUMNS } from '../groups';
import { payCond, noticeCond } from '../search/pay';
import { locationPattern } from '../search/rank';
import type { JobSearch, SearchResult } from '../app';
import type { MeiliClient } from './client';
import { buildMeiliFilter, buildMeiliQuery } from './filter';

export const EXCERPT_CHARS = 240;

export const CARD_META = `jsonb_strip_nulls(jsonb_build_object(${[
  'seniority', 'yoe_min', 'yoe_max', 'salary_min', 'salary_max', 'currency', 'salary_period', 'notice_period_days',
  'requirements_summary', 'tech_stack', 'required_skills', 'remote_policy', 'cities', 'site_fields',
].map((k) => `'${k}', m.structured_metadata->'${k}'`).join(', ')}))`;

export async function meiliSearchJobs(
  client: MeiliClient,
  search: JobSearch,
  dbReader = DB,
  indexOverride?: string
): Promise<SearchResult> {
  const { limit, offset, sort, includeExcerpt = false, pref = {} } = search;
  const q = buildMeiliQuery(search);
  const filter = buildMeiliFilter(search);
  const sortParam = sort === 'recent' ? ['posted:desc'] : [];

  // Leftover Postgres filters that cannot live in Meilisearch
  const leftoverWhere: string[] = [];
  const leftoverParams: any[] = [];
  const { nlf = {}, atsProvider, city } = search;

  if (nlf.salary_lpa_min !== undefined || nlf.salary_lpa_max !== undefined) {
    const pay = payCond(nlf.salary_lpa_min, nlf.salary_lpa_max);
    leftoverWhere.push(pay.sql);
    leftoverParams.push(...pay.params);
  }
  if (nlf.notice_max_days !== undefined) {
    const n = noticeCond(nlf.notice_max_days);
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

  const hasLeftover = leftoverWhere.length > 0;
  // If leftover filters exist, ask for a wider window so post-filtering still fills the page
  const meiliLimit = hasLeftover
    ? Math.min(1000, Math.max(offset + limit + 30, (offset + limit) * 2))
    : limit + 1;
  const meiliOffset = hasLeftover ? 0 : offset;

  const askFacets = offset === 0 && (
    (search.qTerms && search.qTerms.length > 0) ||
    (search.softTerms && search.softTerms.length > 0) ||
    (search.sector && search.sector.length > 0)
  );

  const meiliRes = await client.search<{ id: string }>(indexOverride || process.env.MEILI_SEARCH_INDEX || client.index, {
    q,
    filter: filter || undefined,
    sort: sortParam.length ? sortParam : undefined,
    limit: meiliLimit,
    offset: meiliOffset,
    attributesToRetrieve: ['id'],
    matchingStrategy: 'last',
    facets: askFacets ? ['sector'] : undefined,
  });

  let sectorFacets: { key: string; count: number }[] | undefined;
  if (meiliRes.facetDistribution?.sector) {
    sectorFacets = Object.entries(meiliRes.facetDistribution.sector)
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count);
  }

  const candidateIds = meiliRes.hits.map((h) => h.id);
  if (candidateIds.length === 0) {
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
      ...(sectorFacets ? { facets: { sector: sectorFacets } } : {}),
    };
  }

  const excerptCols = includeExcerpt
    ? `LEFT(COALESCE(m.cleaned_description, m.raw_description), ${EXCERPT_CHARS}) AS excerpt, m.structured_metadata`
    : `${CARD_META} AS structured_metadata`;

  let hydrateSql = `
    SELECT m.id, m.group_id, m.company, m.title, m.location, m.workplace_type, m.country_code, m.employment_type,
           COALESCE(m.apply_url, m.url) AS url, COALESCE(m.posted_at, m.created_at) AS posted_at, ${JOB_FLAG_COLUMNS('m.')}, ${excerptCols}
    FROM jobs m
    WHERE m.id = ANY(?::uuid[])${indexOverride ? " AND m.status = 'active' AND m.is_flagged = false AND m.hidden_reason IS NULL" : ''}
  `;
  const hydrateParams: any[] = [candidateIds];
  if (hasLeftover) {
    hydrateSql += ` AND ${leftoverWhere.join(' AND ')}`;
    hydrateParams.push(...leftoverParams);
  }

  const dbRes = await dbReader.read(hydrateSql).bind(...hydrateParams).all();
  const cardById = new Map<string, any>(dbRes.results.map((r: any) => [r.id, r]));

  // Preserve Meilisearch candidate ordering!
  let orderedRows = candidateIds.map((id) => cardById.get(id)).filter(Boolean);

  if (hasLeftover) {
    orderedRows = orderedRows.slice(offset, offset + limit + 1);
  }

  const rows = await withGroupInfo(orderedRows, pref);
  const total = meiliRes.estimatedTotalHits ?? meiliRes.totalHits ?? rows.length;

  return {
    rows,
    total,
    total_estimated: true,
    search_ms: meiliRes.processingTimeMs,
    search: {
      mode: rows.length > 0 ? 'all' : 'none',
      terms: [],
      expanded: [],
      suggestions: [],
    },
    ...(sectorFacets ? { facets: { sector: sectorFacets } } : {}),
  };
}
