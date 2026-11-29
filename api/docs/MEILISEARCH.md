# Meilisearch Integration

CareerAgent uses Meilisearch as the search engine for free-text job search (`GET /v1/jobs?q=...`) and for sector-only filters.

## Indexes and Fallback Chain

- **`jobs_in`** (live, synced): India only. The sync scope is `IN_SCOPE_SQL` in `src/meili/sync.ts` (`country_code = 'IN'`, or a null country whose location text is Indian). Production sets `MEILI_INDEX=jobs_in` and `MEILI_SEARCH_INDEX=jobs_in`.
- **`jobs`** (frozen): the old full index, no longer synced. Searches whose `countries` filter is set and does not include `IN` are served from it (`MEILI_WORLD_INDEX`, default `jobs`). Its results get staler over time.
- **Postgres full-text** (last resort): if the world-index search throws, `searchJobRowsUncached` (`src/app.ts`) runs `search_tsv @@ websearch_to_tsquery('english', ...)` and the response carries `search.note = "slower_outside_india"`.
- Text or sector searches with Meilisearch unset (`MEILI_URL` empty) throw 503 `search_unavailable`. An India search never falls back to Postgres: if Meilisearch fails it returns the error.
- Feed requests without words or sector use Postgres (`created_at DESC` for `sort=recent`, otherwise `COALESCE(posted_at, created_at) DESC`), not Meilisearch.

## Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `MEILI_URL` | `""` | Base URL of Meilisearch (e.g. `http://localhost:7700`). Search is enabled only when set. When unset, text search returns 503 `search_unavailable`. |
| `MEILI_KEY` | `""` | Master key or API key for Meilisearch authentication. |
| `MEILI_INDEX` | `"jobs"` | Index the sync worker writes to and applies settings to (production: `jobs_in`). |
| `MEILI_SEARCH_INDEX` | unset (falls back to `MEILI_INDEX`) | Index India searches read from (production: `jobs_in`). |
| `MEILI_WORLD_INDEX` | `"jobs"` | Frozen index used for searches outside India. |
| `MEILI_SYNC_BATCH` | `500` | Documents per sync batch (`BATCH_SIZE`). The hosted deployment runs `2000`; raise it for a full backfill. |

## Document Shape & Settings

Each indexed document corresponds to an active, visible job posting:

```json
{
  "id": "c56a4180-65aa-42ec-a945-5fd21dec0538",
  "title": "Staff Software Engineer",
  "company": "Acme Corp",
  "company_key": "acme corp",
  "skills": ["typescript", "node.js", "postgres"],
  "location": "Bengaluru, India",
  "country": "IN",
  "cities": ["Bengaluru"],
  "workplace_type": "remote",
  "employment_type": "full_time",
  "seniority": "senior",
  "job_category": "engineering",
  "yoe_min": 5,
  "yoe_max": 8,
  "posted": 1763198400,
  "desc": "Cleaned description, whitespace collapsed, capped at 10,000 characters (DESC_CHARS)...",
  "sector": null
}
```

### Settings (Applied Idempotently at Startup)

- **Searchable Attributes**: `["title", "skills", "company", "desc"]` (ordered by ranking precedence)
- **Filterable Attributes**: `["country", "location", "company", "company_key", "cities", "workplace_type", "employment_type", "seniority", "job_category", "yoe_min", "yoe_max", "skills", "posted", "sector"]`
- **Sortable Attributes**: `["posted"]`
- **Pagination**: `maxTotalHits: 5000` (`MEILI_MAX_TOTAL_HITS`)
- **Faceting**: `sortFacetValuesBy: { '*': 'count' }`, `maxValuesPerFacet: 200` (above the largest vocabulary; skills are cut to the top 20 in the response).
- **Ranking rules**: `words, typo, proximity, exactness, attribute, sort, posted:desc`. `exactness` sits before `attribute` so an exact token in a lower-weight attribute (company `CRED`) beats a prefix in the title (`credit`). Changing the order re-ranks only; it does not reindex.
- **Newest with text** (`sort=recent` and a non-empty `q`, `src/meili/search.ts` `byDate`): `sort` ranks only after relevance, so it cannot be moved earlier (that undoes the CRED fix). Instead one search takes the relevant pool (`RECENT_POOL` 1000, no `sort`, `showRankingScoreDetails`), the API orders it by `posted` desc, and pages slice that pool. `total` is Meilisearch's count scaled by the share of the pool the exact-word filter kept (the pool size when the pool is not full), flagged `total_estimated`; `max_depth` drops to the pool size, so the web says how many of them can be paged. Measured on the hosted `jobs_in` index: 1000-hit pool 30-80 ms warm (vs 10-30 ms for a 21-hit page; 300 ms+ on cold terms), 5000 hits 130-200 ms warm but seconds when cold, hence 1000. Tradeoffs: only the newest of the 1000 most relevant matches (a broad query like `sales` is not a global date scan), and hits whose words match only as a prefix leave the pool (`exactWordsHit`: `exactness.matchingWords` < `maxMatchingWords`), so `cred` newest lists the CRED jobs, not `credit` ones, while `react` keeps postings that mention React anywhere (a score threshold cut `react` to 114 title hits of 17k). Relevance sort and queries with no text are unchanged.
- **Synonyms**: `synonyms` is generated from the alias groups in `src/search/synonyms.ts` (`meiliSynonyms()`: each term maps to the other members of its group: k8s/kubernetes, js/javascript, ml/machine learning ...), the same groups the Postgres ranker expands. Edit the groups, not the index. Applied through the same drift mechanism; the first boot after this change sends one settings task (re-indexes the words, not the documents).
- **Matching Strategy**: `last` (default loose matching). It drops words from the right, so `buildMeiliQuery` moves quoted phrases to the front of the query.
- **Typo tolerance**: enabled; one typo from 6-letter words, two typos from 10-letter words (`minWordSizeForTypos: { oneTypo: 6, twoTypos: 10 }`); disabled on the `skills` attribute
- **Proximity precision**: `byAttribute` (smaller, cheaper index)
- **Ranking rules**: `words, typo, proximity, attribute, sort, exactness, posted:desc` (newest first among equal matches)
- **Search cutoff**: `searchCutoffMs: 1500` (a slow search returns what it has)
- **Matching Strategy**: `last` (default loose matching), sent per query
- **Sort**: `sort=recent` adds `posted:desc` on the Meilisearch path (the document's own date). The Postgres feed path orders `sort=recent` by `created_at` (newest first seen), so the two differ.
- Settings are applied to `MEILI_INDEX` only (`applyMeiliSettings`), not to the frozen world index.

`desiredMeiliSettings()` in `src/meili/sync.ts` is the single source. `applyMeiliSettings` reads the live settings first (`diffMeiliSettings`, `src/meili/drift.ts`) and sends nothing when they match, so a restart enqueues no task.

### Rollout of the faceting settings (no reindex)

The faceting change touches no filterable attribute, so no document is re-indexed; Meilisearch only rebuilds its small facet-order structures in the background. On the first boot of the new API, `applyMeiliSettings` sends one settings task. Check `GET /v1/admin/meili`: `settings_drift` must be `[]` afterwards. A later change to `MEILI_FILTERABLE_ATTRIBUTES` (a new filterable field) DOES reindex every document: do it in a quiet hour, expect `is_indexing: true` for a while, and leave `meili:sync:cursor` alone.

### Facets and query operators

- `GET /v1/jobs?facets=workplace_type,seniority,job_category,employment_type,skills,sector` adds `facets.<name>: [{key,count}]` (most frequent first) to the first page of a search served by Meilisearch (free text or `sector`). Opt-in because each facet is a count pass over the matches. `sector` keeps its old behaviour (always on the first page of such a search).
- Free text `q`: uppercase `OR` outside quotes (max 5 alternatives) and a leading `title:` are parsed first (`src/search/operators.ts`). Alternatives become comma parts (the route's existing "alternatives scored together"; Meilisearch ranks all-words matches first under `matchingStrategy: last`, it has no true OR). `title:` sends `attributesToSearchOn: ['title']`. Not applied to the Postgres fallback outside India. Ambiguous input is searched as typed.
- `ignored_params` / `ignored_values` on the response name unknown query params and unknown values of closed vocabularies with a `did_you_mean`; `src/search/queryParams.ts` (keep `JOBS_PARAMS` in step when the route reads a new param).

### Meilisearch vs Postgres filter parity

`buildMeiliFilter` (`src/meili/filter.ts`) and `jobFilter` (`src/app.ts`) must select the same jobs. Where Meilisearch cannot express the SQL rule, the filter is widened and `meiliSearchJobs` post-filters in Postgres:

- `company=`: exact `company_key` OR name prefix in both (`companyPrefixKeys` lists the prefix keys from the cached company index for Meilisearch).
- Country `IN`: SQL `country_code = 'IN' OR (country_code IS NULL AND Indian location)`; the India index holds country-less jobs only when their location is Indian (`IN_SCOPE_SQL`), so the Meilisearch filter adds `OR country IS NULL` (not on the world index).
- Named cities: Meilisearch adds `cities IS EMPTY`, Postgres then applies the shared `citiesCond` (`src/search/rank.ts`, location-text fallback).
- `job_category`: null category passes only when words remain (as `jobFilter`).
- Known gap: `must_skills` for unenriched jobs (SQL falls back to text, Meilisearch needs the skill in `skills`).

### Post-filtered pages

Salary, notice, `ats_provider`, `location` city and the named-city text fallback run in Postgres after Meilisearch. `meiliSearchJobs` scans Meilisearch in windows (up to 4 x 1,000 hits) until the page plus one row is filled. `total` is then exact (no `total_estimated`) only when every hit was scanned; otherwise it is the survivors scaled by the survivor share and `total_estimated: true`, never Meilisearch's raw `estimatedTotalHits`. `facets` still count the unfiltered Meilisearch matches. `include_unstated=0` makes the salary/notice filters also drop jobs that state nothing.

### Phrase search (follow-up, not applied)

`"react native" python` kept the phrase in the query, but two things weaken it. (1) `matchingStrategy: last` drops from the right: fixed by putting phrases first. (2) `proximityPrecision: 'byAttribute'` (set in `desiredMeiliSettings`) stores no word positions inside an attribute, so a phrase only requires its words in the same attribute, not adjacent: `react ... native` matches. Restoring exact phrases needs `proximityPrecision: 'byWord'`, which REINDEXES every document and grows the index. Not applied; do it in a quiet hour if exact phrases matter, then check `settings_drift` and `is_indexing`.

## What Runs

### 1. Incremental Sync Job (`meili-sync`)
- **Interval**: Runs every ~1 minute (`startMeiliSync` in `src/meili/sync.ts`, started from `src/index.ts`).
- **Advisory Lock**: Runs under Postgres advisory lock `727282` to avoid duplicate runs across processes.
- **Audit**: Logged in `cron_runs` table via `recordCron('meili-sync')`.
- **Cursor Tracking**: Selects visible jobs where `updated_at >= cursor - 5s` (5-second overlap). Cursor is persisted in Redis (`meili:sync:cursor`) and Postgres (`app_settings` key `meili_sync_cursor`).
- **Batch size**: `MEILI_SYNC_BATCH` documents (default 500, 2000 on the hosted deployment).
- **Scope**: only India's jobs are indexed (`IN_SCOPE_SQL`); a job that leaves scope is deleted from the index.
- **Backpressure Guard**: Bounded queue — if Meilisearch has more than 2 enqueued tasks (`MAX_ENQUEUED_TASKS`), the sync worker waits before dispatching new batches.
- **Deletes**: Jobs updated to `expired`, `is_flagged = true`, or `hidden_reason IS NOT NULL` are deleted from the Meilisearch index in the same batch pass.

### 2. Nightly Reconcile (`meili-reconcile`)
- **Schedule**: Once daily during the 04:xx UTC hour.
- **Advisory Lock**: Runs under Postgres advisory lock `727283`.
- **Audit**: Logged in `cron_runs` table via `recordCron('meili-reconcile')`.
- **Drift Detection**: Compares count of active, visible jobs in Postgres (`status = 'active' AND is_flagged = false AND hidden_reason IS NULL`) with `numberOfDocuments` in Meilisearch.
- **Drift Repair**: If counts differ, recent visible postings are upserted, drift count is logged, and sync lag is updated.

## Observability

- **Admin Endpoint**: `GET /v1/admin/meili` (requires admin auth) reports:
  ```json
  {
    "enabled": true,
    "url": "http://127.0.0.1:7700",
    "index": "jobs_in",
    "last_sync_at": "2026-11-18T00:30:00.000Z",
    "cursor": "2026-11-18T00:29:55.000Z",
    "lag_seconds": 5,
    "doc_count": 1185713,
    "is_indexing": false,
    "last_error": null,
    "settings_drift": []
  }
  ```
  `settings_drift` lists each live index setting that differs from `desiredMeiliSettings()` as `{setting, expected, actual}`; `[]` is in step, `null` means the settings could not be read.
- **Cron Observability**: `GET /v1/admin/cron-runs?job=meili-sync` and `GET /v1/admin/cron-runs?job=meili-reconcile`.

## How to Rebuild the Index

To completely rebuild the index from Postgres into Meilisearch:

1. **Reset Cursor**:
   Delete or set the cursor in Redis and Postgres:
   ```bash
   # In Redis:
   redis-cli DEL meili:sync:cursor

   # In Postgres:
   DELETE FROM app_settings WHERE key = 'meili_sync_cursor';
   ```

2. **Re-initialize Index**:
   ```bash
   # Delete existing index if desired:
   # Only the live index (MEILI_INDEX, jobs_in). Never delete the frozen world index `jobs`: it cannot be rebuilt from the sync.
   curl -X DELETE "http://127.0.0.1:7700/indexes/jobs_in" -H "Authorization: Bearer <MEILI_KEY>"
   ```

3. **Start / Restart API**:
   The API will apply settings idempotently and stream the backlog in batches with backpressure guards until fully synchronized.

## Job Sectors

Job sectors classify employers into industry verticals (`banking`, `insurance`, `pharma`, `defence`, `healthcare`, `education`, `government`).

- **Derived Data**: Sector is derived at index time via `detectSector` (`src/sector.ts`) and stored exclusively in the Meilisearch index (`sector` attribute). It is not a Postgres column and requires no database migration.
- **Filtering**: `GET /v1/jobs?sector=banking,insurance` translates to `sector IN ["banking", "insurance"]`. When a `sector` filter is supplied without search text words, the query routes through Meilisearch (sorted by `posted:desc` for recent sort, else relevance) since Postgres has no sector column.
- **Facet Counts**: Requests to `GET /v1/jobs` with offset 0 and a text or sector filter request `facets: ['sector']` from Meilisearch and return the breakdown under `facets.sector`.
- **Landing Stats**: `GET /v1/stats/overview` queries Meilisearch for sector distribution and exposes `by_sector`, `government_jobs`, `banking_jobs`, and `sectors`, cached in Redis for 1 hour with graceful degradation if Meilisearch is unavailable.
- **Backfill**: `scripts/backfill-sector.ts` streams visible postings from Postgres and updates `sector` on existing documents via `PUT /indexes/<MEILI_INDEX>/documents` (`jobs_in` in production).
