# docs

- `ENRICHMENT_V2.md` - AI enrichment v2 design (field-only extraction, rules fill-in).
- `migrations/0038_job_freshness.sql` - Postgres migration for job freshness; applied by hand on the API database.
- `provider-batches/2026-10-18/` - per-batch reports from the Oct 18 provider additions (historical).

Scheduling (cron, compose) is deployment-specific and not documented here.
- `NEW_PROVIDERS_*.md`, `COMPANY_GAPS_*.md`, `PRIORITY_COMPANY_BOARDS.md`, `NO_FEED_COMPANIES.md`, `gov-*` - research notes behind provider and board additions (historical). The `additions-*.json` files they name were merged into `providers.json` and removed (Nov 2026); USAJOBS and France Travail stay unmerged (they need API keys).
