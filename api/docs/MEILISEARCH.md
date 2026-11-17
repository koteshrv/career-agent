# Meilisearch Integration

CareerAgent uses Meilisearch as its primary and only search engine for free-text job search (`GET /v1/jobs?q=...`).

## Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `MEILI_URL` | `""` | Base URL of Meilisearch (e.g. `http://localhost:7700` or `http://127.0.0.1:7700`). Free-text search is enabled only when set. When unset or unavailable, text search returns 503 `search_unavailable`. |
| `MEILI_KEY` | `""` | Master key or API key for Meilisearch authentication. |
| `MEILI_INDEX` | `"jobs"` | Index name containing job posting documents. |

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
  "desc": "Cleaned description capped at 100,000 characters...",
  "sector": null
}
```

### Settings (Applied Idempotently at Startup)

- **Searchable Attributes**: `["title", "skills", "company", "desc"]` (ordered by ranking precedence)
- **Filterable Attributes**: `["country", "location", "company", "company_key", "cities", "workplace_type", "employment_type", "seniority", "job_category", "yoe_min", "yoe_max", "skills", "posted", "sector"]`
- **Sortable Attributes**: `["posted"]`
- **Pagination**: `maxTotalHits: 10000`
- **Matching Strategy**: `last` (default loose matching)

## What Runs

### 1. Incremental Sync Job (`meili-sync`)
- **Interval**: Runs every ~1 minute (`startMeiliSync` in `src/meili/sync.ts`, started from `src/index.ts`).
- **Advisory Lock**: Runs under Postgres advisory lock `727282` to avoid duplicate runs across processes.
- **Audit**: Logged in `cron_runs` table via `recordCron('meili-sync')`.
- **Cursor Tracking**: Selects visible jobs where `updated_at >= cursor - 5s` (5-second overlap). Cursor is persisted in Redis (`meili:sync:cursor`) and Postgres (`app_settings` key `meili_sync_cursor`).
- **Backpressure Guard**: Bounded queue — if Meilisearch has more than 2 enqueued tasks, the sync worker waits before dispatching new batches.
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
    "index": "jobs",
    "last_sync_at": "2026-11-18T00:30:00.000Z",
    "cursor": "2026-11-18T00:29:55.000Z",
    "lag_seconds": 5,
    "doc_count": 1185713,
    "is_indexing": false,
    "last_error": null
  }
  ```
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
   curl -X DELETE "http://127.0.0.1:7700/indexes/jobs" -H "Authorization: Bearer <MEILI_KEY>"
   ```

3. **Start / Restart API**:
   The API will apply settings idempotently and stream the backlog in batches with backpressure guards until fully synchronized.

## Job Sectors

Job sectors classify employers into industry verticals (`banking`, `insurance`, `pharma`, `defence`, `healthcare`, `education`, `government`).

- **Derived Data**: Sector is derived at index time via `detectSector` (`src/sector.ts`) and stored exclusively in the Meilisearch index (`sector` attribute). It is not a Postgres column and requires no database migration.
- **Filtering**: `GET /v1/jobs?sector=banking,insurance` translates to `sector IN ["banking", "insurance"]`. When a `sector` filter is supplied without search text words, the query routes through Meilisearch (sorted by `posted:desc` for recent sort, else relevance) since Postgres has no sector column.
- **Facet Counts**: Requests to `GET /v1/jobs` with offset 0 and a text or sector filter request `facets: ['sector']` from Meilisearch and return the breakdown under `facets.sector`.
- **Landing Stats**: `GET /v1/stats/overview` queries Meilisearch for sector distribution and exposes `by_sector`, `government_jobs`, `banking_jobs`, and `sectors`, cached in Redis for 1 hour with graceful degradation if Meilisearch is unavailable.
- **Backfill**: `scripts/backfill-sector.ts` streams visible postings from Postgres and updates `sector` on existing documents via `PUT /indexes/jobs/documents`.
