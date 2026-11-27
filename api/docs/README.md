# docs

- [MEILISEARCH.md](MEILISEARCH.md) Meilisearch free-text search engine, sync cron, nightly reconcile, and rebuild instructions.
- [RANKING.md](RANKING.md) stored Rank all: depth by plan, floor/cap, cursor, rebuild triggers, timings.
- [AI_PROVIDERS.md](AI_PROVIDERS.md) self-host AI layer (`src/ai`): providers, the SELFHOST seam in `geminiClient`, config hooks, how to add a provider.
- [LOGOS.md](LOGOS.md) company logo waterfall (override, Wikidata, site assets, Google), low_res rule, webp normalisation.
- [TWO_HOST.md](TWO_HOST.md) laptop primary + Pi replica: env, read/write routing.
- [CLOUDFLARE_RATE_LIMIT.md](CLOUDFLARE_RATE_LIMIT.md) edge rate-limit rule.
- [DATABASE_QUERIES.md](DATABASE_QUERIES.md) admin SQL snippets.
- [PI_DDL_ADDENDUM.sql](PI_DDL_ADDENDUM.sql) DDL to run by hand on the Pi for migration 0061 (historical pattern).
- [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) design intent; partly stale (banner at top lists differences).
- [CROWDSOURCE_NETWORK_ROADMAP.md](CROWDSOURCE_NETWORK_ROADMAP.md) stale original roadmap, kept as history.

Reference: [../postman/](../postman/). Agent rules: [../AGENTS.md](../AGENTS.md).

## Product analytics

`product_events` (migration 0084; apply on the Pi first, `docs/PI_DDL_ADDENDUM.sql`) holds first-party events: `POST /v1/events`, `POST /v1/client-errors` and server emits (signup, login, AI calls/failures, out of credits, payment, 5xx). No IP, email or free text; props are at most 10 short scalars (1 KB). Browsers must send `Content-Type: application/json` and an allowlisted Origin (fetch keepalive, or a sendBeacon Blob of that type). `GET /v1/admin/api-metrics` reads the in-memory per-route ring (`src/apiMetrics.ts`, 24 h, resets on restart). Retention: nothing prunes the table yet; add a periodic `DELETE ... WHERE at < now() - interval '90 days'` when it grows.
