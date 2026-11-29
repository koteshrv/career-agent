# 11 Architecture Decisions (ADR)

- **Purpose**: record why the major design choices were made, and what each one costs.
- **Audience**: backend engineers and contributors.
- **Source files**: `api/docs/SYSTEM_DESIGN.md`, `seeder/docs/*.md`, and the files and migrations cited per decision.

This page keeps the original ADR numbers so cross-references from other pages still work. Dates come from commits and design notes at the time. Two kinds of decision are not reproduced in full:

- **Hosting and operations decisions** (hardware layout, host promotion, network egress, job-timer cadence) describe one operator's deployment, not the product. They are summarised in one line each and the detail stays in private ops tooling. They are marked "ops summary" below.
- **Self-host mode** is a decision of its own: ADR-004 is superseded by ADR-026.

ADR-013 is superseded by ADR-014. ADR-002 is partly superseded because the API now has accounts, and ADR-005's SQL text-search stage is partly superseded by ADR-023 (Meilisearch). Items the original notes left open are marked `[UNKNOWN]`.

## Summary

| ADR | Title | Status | Date | Focus |
| --- | --- | --- | --- | --- |
| ADR-001 | Direct ATS ingestion vs. public aggregator scraping | Accepted | 2026-09-01 | Data ingestion and provenance |
| ADR-002 | Zero-PII anonymous core, later extended with accounts and encrypted storage | Partially superseded | 2026-09-05 | Privacy and cryptography |
| ADR-003 | Provider-scoped user identity vs. email-only matching | Accepted | 2026-09-11 | Authentication |
| ADR-004 | Parking the self-hosted monolith in favour of a hosted beta | Superseded by ADR-026 | 2026-10-18 | Product strategy |
| ADR-005 | Two-stage semantic ranking with pgvector | Accepted | 2026-10-20 | Search and relevance |
| ADR-006 | Deterministic JD markdown normalization vs. LLM rewriting | Accepted | 2026-10-20 | Data integrity and cost |
| ADR-007 | Location-only filtering vs. job-title filtering | Accepted | 2026-10-22 | Regional pipeline strategy |
| ADR-008 | Static web app on a CDN, API behind an outbound-only tunnel | Accepted (ops summary) | 2026-09-11 | Perimeter and networking |
| ADR-009 | Typst PDF rendering with an isolated LaTeX sandbox | Accepted | 2026-10-24 | Document generation and safety |
| ADR-010 | Scraping boundary and stealth rendering | Accepted | 2026-10-19 | Ingestion compliance |
| ADR-011 | Logged-out public ingestion of Work at a Startup | Accepted | 2026-10-23 | Ingestion policy |
| ADR-012 | Model split by task and a multi-key Gemini pool | Accepted | 2026-10-20 | AI infrastructure |
| ADR-013 | Consolidation to a single Pro plan (migration 0067) | Superseded by ADR-014 | 2026-11-04 | Monetization |
| ADR-014 | Two-tier passes (Plus and Pro) | Accepted | 2026-11-08 | Monetization and compute tiering |
| ADR-015 | Direct-to-Postgres enricher upsert, dropping `POST /v1/jobs` | Accepted | 2026-11-07 | Ingestion throughput |
| ADR-016 | Two-host cutover with a replica | Superseded (ops summary) | 2026-11-01 | Hardware topology |
| ADR-017 | Single primary database host and pull-only workers | Accepted (ops summary) | 2026-11-12 | Hardware topology |
| ADR-018 | Local native releases instead of hosted CI/CD | Accepted | 2026-11-12 | Build and release |
| ADR-019 | Stored per-user candidate ranking and incremental background builds | Accepted | 2026-11-13 | Query latency and scaling |
| ADR-020 | Longitudinal sighting log for freshness | Accepted | 2026-10-17 | Ingestion integrity |
| ADR-021 | One-time 30-day passes vs. recurring auto-debit | Accepted | 2026-11-04 | Payments |
| ADR-022 | Sharded batch pipeline and a dedicated enricher loop | Accepted (ops summary) | 2026-11-13 | Pipeline concurrency |
| ADR-023 | Meilisearch replaces Postgres full-text search for job search | Accepted | 2026-11-18 | Search latency and relevance |
| ADR-024 | External monitor feeds the public status page | Accepted | 2026-11-17 | Observability |
| ADR-025 | No overnight India batch pulls | Accepted (ops summary) | 2026-11-20 | Pipeline scheduling |
| ADR-026 | Self-host mode lives in the monorepo | Accepted | 2026-11-29 | Distribution |

## Decisions

### ADR-001: Direct ATS ingestion vs. public aggregator scraping

- **Date / status**: 2026-09-01 / Accepted
- **Context**: Commercial job boards and search engines carry third-party recruiter spam, ghost listings, stale postings reposted to game timestamps, and lead-generation traps that harvest applicants' phone numbers and resumes (`api/docs/SYSTEM_DESIGN.md`).
- **Decision**: Ingest postings directly from employer applicant tracking systems (Greenhouse, Lever, Workday, Ashby, SmartRecruiters, Phenom, Darwinbox, SuccessFactors and others; see `seeder/providers.json`). Bypass commercial aggregators and consultancies.
- **Cost**: Many distinct ATS scrapers to maintain, and API variations across tenants.
- **Evidence**: `seeder/database/pg.py` (`upsert_jobs`), `seeder/providers.json`, `api/docs/SYSTEM_DESIGN.md`.
- **Open**: alternatives considered are not recorded `[UNKNOWN]`.

### ADR-002: Zero-PII anonymous core, later extended with accounts and encrypted storage

- **Date / status**: 2026-09-05 / Partially superseded by the accounts layer (`api/src/saas/`)
- **Context**: The first design chose zero accounts and zero PII: salted IP hashes and no user identities (`api/docs/SYSTEM_DESIGN.md`).
- **Decision**: Anonymous search stays open without an account. The API now also has accounts and per-user sync routes (`api/src/saas/index.ts`, `api/src/saas/sync.ts`). Stored resumes and generated PDFs are AES-256-GCM encrypted with `FILE_ENC_KEY` (`api/src/saas/storage.ts`). PII redaction before any AI call lives in `api/src/saas/pii-redact.ts`.
- **Cost**: Server-side full-text search over encrypted resumes is not possible, and key rotation needs discipline.
- **Evidence**: `api/src/saas/sync.ts`, `api/src/saas/storage.ts`, `api/src/errorLog.ts`, `api/docs/SYSTEM_DESIGN.md`.
- **Open**: whether the zero-account rule in `SYSTEM_DESIGN.md` is formally retired or still describes the intended anonymous tier `[UNKNOWN]`.

### ADR-003: Provider-scoped user identity vs. email-only matching

- **Date / status**: 2026-09-11 / Accepted
- **Context**: The first authentication code matched accounts on email address alone.
- **Decision**: Scope identity to the `user_identities` key `(provider, provider_user_id)` (`api/migrations/0012_saas_accounts.sql`), using the provider's immutable subject (Google `sub`, GitHub numeric `id`). Accounts without a recorded subject backfill `provider_user_id` at their next login.
- **Cost**: Additive schema columns and a lazy backfill inside login transactions.
- **Evidence**: `api/schema.sql` (`user_identities`), `api/src/saas/session.ts`, `api/migrations/0012_saas_accounts.sql`.

### ADR-004: Parking the self-hosted monolith in favour of a hosted beta

- **Date / status**: 2026-10-18 / Superseded by ADR-026
- **Context**: CareerAgent started as a single-user self-hosted Docker application (FastAPI, SQLite and React).
- **Decision**: On 2026-10-18 the owner put the self-host application on hold and moved engineering to the hosted service at `careeragent.fyi`.
- **Cost**: Delayed open-source contributions and self-host adoption.
- **Status note**: this was reversed. Self-host now exists again, built from the same code as the hosted service (ADR-026).

### ADR-005: Two-stage semantic ranking with pgvector

- **Date / status**: 2026-10-20 / Accepted
- **Context**: Brute-force vector similarity over hundreds of thousands of job embeddings per query is too slow, and it ignores hard constraints such as location, work mode and salary floor.
- **Decision**: Two stages. 1. SQL filters (location, unflagged, work mode) plus a heuristic score for title, years of experience and skill overlap (`matchScore`, 0 to 100, `api/src/search/rank.ts` and `api/src/saas/matchscore.ts`). 2. Cosine re-ranking with `pgvector` HNSW indexes over 768-dimensional embeddings stored in `job_embeddings`. The embedding model is `gemini-embedding-2` or a local Ollama `nomic-embed-text` (`api/src/saas/embed.ts`).
- **Cost**: The HNSW index on `job_embeddings` is large (several GB at hosted scale), and autovacuum on it needs tuning on small hosts.
- **Evidence**: `api/src/search/rank.ts`, `api/src/saas/embed.ts`, `api/docs/RANKING.md`.
- **Update 2026-11-20**: stage 1's free-text matching in Postgres (`search_tsv`) no longer serves `GET /v1/jobs` text search; Meilisearch does (ADR-023). Postgres full-text remains only as the fallback for non-India countries. The pgvector re-ranking stage is unchanged.

### ADR-006: Deterministic JD markdown normalization vs. LLM rewriting

- **Date / status**: 2026-10-20 / Accepted
- **Context**: Most scraped job descriptions were single-line walls of text or contained unparsed HTML. Using an LLM to reformat every description was proposed.
- **Decision**: Reject LLM rewriting. Use a deterministic, versioned HTML-to-Markdown converter that keeps structure without changing words, and store the original compressed payload beside `cleaned_description`. LLM enrichment is limited to structured fields (skills, years of experience, salary).
- **Cost**: Custom HTML parsing rules for malformed ATS layouts.
- **Evidence**: `seeder/docs/ENRICHMENT_V2.md`, `seeder/fetcher/` and `seeder/sources/`.
- **Open**: the converter's exact file was not re-confirmed for this page `[UNKNOWN]`.

### ADR-007: Location-only filtering vs. job-title filtering

- **Date / status**: 2026-10-22 / Accepted
- **Context**: For the India corpus, an engineering proposal filtered by India geography plus a whitelist of tech titles.
- **Decision**: The owner rejected title filtering ("we can miss few"). Ingestion filters by location only (cities, states, "India"); all disciplines are accepted. A plain "Remote" is accepted only if the company has confirmed Indian listings. Weak regional words ("Asia", "Global") count only for region-only listings.
- **Cost**: More rows, and a need for solid location-normalization tables.
- **Evidence**: `seeder/database/geo.py` (`india_gate`).

### ADR-008: Static web app on a CDN, API behind an outbound-only tunnel

- **Date / status**: 2026-09-11 / Accepted (ops summary)
- **Context**: Hosting on residential hardware means no static public IPv4, ISP address changes and exposure from open router ports.
- **Decision**: The web app is a static single-page app served from a CDN (`careeragent.fyi`). API traffic reaches the host through an outbound-only tunnel to `api.careeragent.fyi`, so the API port is not exposed to the public internet.
- **Cost**: A hard dependency on the CDN's edge and the tunnel daemon.
- **Evidence**: private ops tooling. A self-host install does neither; it binds to localhost by default (`docs/ARCHITECTURE.md`).

### ADR-009: Typst PDF rendering with an isolated LaTeX sandbox

- **Date / status**: 2026-10-24 / Accepted
- **Context**: `pdflatex` needed a multi-gigabyte TeX Live image, took seconds per document, and user text risked LaTeX injection.
- **Decision**: 1. Built-in resume templates use Typst (`api/src/saas/resume.ts`, `api/src/saas/resume-typst.ts`): a small static binary that compiles in milliseconds and reads user data as external JSON, so user text is never parsed as markup. 2. Sandboxed LaTeX stays only for users who upload their own `.tex` files (`api/src/saas/latex.ts`, `api/src/latex-worker.ts`, the `latex` target of `api/Dockerfile`).
- **Cost**: Two typesetting paths to maintain.
- **Evidence**: `api/src/saas/resume.ts`, `api/src/saas/latex.ts`, `api/Dockerfile`.

### ADR-010: Scraping boundary and stealth rendering

- **Date / status**: 2026-10-19, expanded 2026-10-24 / Accepted
- **Context**: Enterprise career portals use bot management and WAF challenges that block plain HTTP requests. The owner asked which technical methods are acceptable.
- **Decision**: 1. Acceptable: decrypting client-side payloads with the page's own public JavaScript keys, running real browser sessions with a stealth driver for portals that need one, and rotating the network egress used for fetching. 2. Forbidden: solving CAPTCHAs, creating fake accounts, and bypassing logins. Stop at once if a site operator asks for an opt-out.
- **Cost**: Egress setup latency and health monitoring. The egress layout is deployment-specific and lives in private ops tooling.
- **Evidence**: `seeder/fetcher/`, `seeder/sources/`.

### ADR-011: Logged-out public ingestion of Work at a Startup

- **Date / status**: 2026-10-23 / Accepted
- **Context**: The owner chose to include postings from `workatastartup.com`. Its Terms of Use forbid automated scraping, but `robots.txt` does not disallow crawling, and logged-out indexing of public ads has legal precedent.
- **Decision**: Ingest with guardrails: 1. Logged-out only, no accounts or credentials. 2. Fetch only through rotated egress, never the operator's own home address. 3. Slow, polite frequency (at most daily).
- **Cost**: Exposed to upstream structure changes and IP blocking.
- **Open**: further guardrails beyond item 3 were cut from the original note `[UNKNOWN]`.

### ADR-012: Model split by task and a multi-key Gemini pool

- **Date / status**: 2026-10-20 / Accepted
- **Context**: Enriching and evaluating hundreds of thousands of jobs is too costly on frontier models, so models are allocated by task risk.
- **Decision**: A multi-key client pool (`api/src/saas/gemini-pool.ts`) rotates across Gemini API keys (`GEMINI_API_KEYS`) from independent projects, targeting small "flash-lite" models. Application-form autofill uses a separate answer chain. The model names change often, so read them from `api/src/saas/gemini-pool.ts` rather than from this page.
- **Cost**: Key management across several cloud projects.
- **Evidence**: `api/src/saas/gemini-pool.ts`, `api/docs/AI_PROVIDERS.md`.

### ADR-013: Consolidation to a single Pro plan (migration 0067)

- **Date / status**: 2026-11-04 / Superseded by ADR-014
- **Context**: Three tiers (Free, Basic, Pro) made entitlement gates and checkout confusing and caused plan-sync bugs.
- **Decision**: Migration `0067_single_pro_plan.sql` collapsed the paid options into one Pro plan; stored `basic` rows became `pro`.
- **Cost**: No cheaper entry tier for price-sensitive candidates.
- **Evidence**: `api/migrations/0067_single_pro_plan.sql`.

### ADR-014: Two-tier passes (Plus and Pro)

- **Date / status**: 2026-11-08 / Accepted
- **Context**: Full-corpus ranking over hundreds of thousands of jobs was expensive per build, and candidates wanted a tier below the single Pro price.
- **Decision**: Two 30-day one-time passes defined in application code (`api/src/saas/pricing.ts`; migration `0072_alerts_last_alert_at.sql` only added the `last_alert_at` column). **Plus** gets a smaller credit allowance, candidate-pool ranking (about 5,000 best skill and title overlaps) and no instant alerts. **Pro** gets a larger allowance, full-corpus ranking and instant Telegram and email alerts. Legacy `basic` subscribers keep Pro entitlements. Prices and credit amounts change, so read them from `api/src/saas/pricing.ts`.
- **Cost**: The UI must explain why Plus depth differs from Pro depth.
- **Evidence**: `api/src/saas/pricing.ts`, `api/src/saas/billing.ts`, `api/docs/RANKING.md`.

### ADR-015: Direct-to-Postgres enricher upsert, dropping `POST /v1/jobs`

- **Date / status**: 2026-11-07 / Accepted
- **Context**: The seeder used to submit jobs over HTTP to `POST /v1/jobs`, into a `job_submissions` staging table.
- **Decision**: Migration `0069_drop_job_submissions.sql` dropped the table and the endpoint was removed. The seeder and enricher write straight to Postgres with batch upserts into `jobs` through `upsert_jobs()` (`seeder/database/pg.py`), using a limited `seeder_writer` role.
- **Cost**: Workers need direct network access to Postgres.
- **Evidence**: `api/migrations/0069_drop_job_submissions.sql`, `seeder/database/pg.py`.
- **Note**: `api/schema.sql` still creates `job_submissions`; see page 08 for this drift.

### ADR-016: Two-host cutover with a replica

- **Date / status**: 2026-11-01 / Superseded by ADR-017 (ops summary)
- **Summary**: The hosted service briefly ran its database on a second, faster machine with the first one as a logical-replication subscriber. Physical replication was rejected because `pg_trgm` behaves differently across CPU architectures. The details are deployment-specific and kept in private ops tooling.

### ADR-017: Single primary database host and pull-only workers

- **Date / status**: 2026-11-12 / Accepted (ops summary)
- **Summary**: After storage pressure on the worker machine, the database, API, Redis, object storage and LaTeX containers were consolidated on one host and the other machine became a pull-only worker that writes to the primary over the LAN. The cost is that heavy ingestion writes cross the network. The details are deployment-specific and kept in private ops tooling.

### ADR-018: Local native releases instead of hosted CI/CD

- **Date / status**: 2026-11-12 to 2026-11-15 / Accepted
- **Context**: Hosted CI stopped working for billing reasons on 2026-11-12, which halted image builds and image publishing.
- **Decision**: Stop depending on hosted CI for deploys. A release script, run locally, does the verification gate first (`npm run typecheck` and the unit tests), then builds and ships. The script is kept in private ops tooling. The public repo's checks are `.github/workflows/smoke.yml` and the commands in `AGENTS.md`.
- **Cost**: Deploys need SSH access from the developer's machine to the host.
- **Evidence**: Flow 9 on page 09.

### ADR-019: Stored per-user candidate ranking and incremental background builds

- **Date / status**: 2026-11-13 / Accepted
- **Context**: Scoring every job per request (roles, experience, skills, excludes, embedding similarity over hundreds of thousands of jobs) cost tens of seconds of CPU.
- **Decision**: Rank scores are precomputed per user. Migration `0081_user_rank_scores.sql` adds `user_rank_scores` and `user_rank_state`; `0083_user_rank_country.sql` adds country handling. Build and read paths are in `api/src/saas/rank-store.ts` and `api/src/saas/rank-worker.ts`; page 04c and Flow 10 describe them.
- **Cost**: Up to 10,000 rows per active user.
- **Evidence**: `api/migrations/0081_user_rank_scores.sql`, `api/migrations/0083_user_rank_country.sql`, `api/src/saas/rank-store.ts`, `api/docs/RANKING.md`.

### ADR-020: Longitudinal sighting log for freshness

- **Date / status**: 2026-10-17 / Accepted
- **Context**: Employers re-post identical jobs under new IDs to trigger "posted today" alerts, so employer timestamps are unreliable.
- **Decision**: Keep a system-observed sighting log: `first_seen_at`, `last_seen_at`, `content_hash` and consecutive `missed_runs` (sighting rules in `seeder/database/db.py`; content hashing in `seeder/database/freshness.py` `[INFERRED]`). Flag same-JD-new-ID by comparing content hashes, close a listing only after repeated misses (reopen if seen again), and detect evergreen requisitions from multi-month presence. See Flow 8 on page 09 for the current closing rule.
- **Cost**: Multi-run history must be tracked in the database.
- **Evidence**: `seeder/database/db.py`, `seeder/database/freshness.py`, `api/src/saas/listing-signals.ts`.

### ADR-021: One-time 30-day passes vs. recurring auto-debit

- **Date / status**: 2026-11-04 / Accepted
- **Context**: In India, RBI rules require additional authentication and e-mandate registration for recurring card auto-debit.
- **Decision**: Sell 30-day access as one-time Razorpay orders (`mode: 'once'`) instead of recurring subscriptions (`api/src/saas/billing.ts`). Access and credits start immediately; at expiry the account returns to Free until the user buys again.
- **Cost**: Needs re-engagement to bring users back to renew.
- **Evidence**: `api/src/saas/billing.ts`, `api/src/saas/pricing.ts`.

### ADR-022: Sharded batch pipeline and a dedicated enricher loop

- **Date / status**: 2026-11-13 to 2026-11-15 / Accepted (ops summary)
- **Context**: Monolithic all-board scrapes used too much RAM, held locks through multi-hour bulk-copy transactions and caused container out-of-memory crashes.
- **Decision**: 1. Runs trigger on a schedule and each run covers one of four curated board batches, split across CPU shards. 2. A failed pull is retried in rounds with different network egress before a board is given up. 3. Enrichment became a dedicated long-running loop instead of a step inside the batch run.
- **Cost**: Timer configuration and lock coordination across shards.
- **Evidence**: `seeder/runner.py`, `seeder/Dockerfile.enricher`; the scheduler and egress configuration are in private ops tooling. Page 06 and Flow 1 describe the seeder side.

### ADR-023: Meilisearch replaces Postgres full-text search for job search

- **Date / status**: 2026-11-18, hardened 2026-11-20 / Accepted
- **Context**: Free-text job search ran on Postgres `search_tsv` over a large corpus on small hardware; query latency and statement timeouts were the pain (`api/docs/MEILISEARCH.md`). The latency figures behind the decision are `[UNKNOWN]`.
- **Decision**: 1. India searches go to the Meilisearch index `jobs_in`, which is live and kept in step by a minute-interval incremental sync (keyset cursor on `updated_at` and id, a drain loop, skipped while 2 or more tasks are queued) plus a nightly reconcile at 04:00 UTC (`api/src/meili/sync.ts`, advisory locks 727282 and 727283, started from `api/src/index.ts`). 2. Searches for other countries use the frozen full index `jobs` (name from `MEILI_WORLD_INDEX`), which is not synced. 3. If a world search throws, the API falls back to the Postgres `search_tsv` query and sets `note: slower_outside_india`. 4. An India search never falls back: a missing `MEILI_URL` or a failing search returns 503 `search_unavailable` with `Retry-After: 5`.
- **Cost**: One more service to run and monitor (admin route `GET /v1/admin/meili`); the index can lag Postgres by about a sync interval; non-India results can go stale because the world index is frozen; the nightly reconcile is the safety net for missed updates.
- **Evidence**: `api/src/app.ts`, `api/src/meili/sync.ts`, `api/docs/MEILISEARCH.md`.
- **Open**: alternatives considered (tuning Postgres, trigram indexes) are not recorded, and so is when the world index will be refreshed or retired `[UNKNOWN]`.

### ADR-024: External monitor feeds the public status page

- **Date / status**: 2026-11-17 / Accepted
- **Context**: The public status page was computed from checks run inside the API process, which cannot report its own outage.
- **Decision**: `GET /v1/status/public` reports the website and API components from an external uptime monitor, and uses the in-process checks as fallback (`api/src/saas/status.ts`).
- **Cost**: Dependency on an external monitor; its credentials live in server config.
- **Evidence**: `api/src/saas/status.ts`.

### ADR-025: No overnight India batch pulls

- **Date / status**: 2026-11-20 / Accepted (ops summary; narrows ADR-022)
- **Context**: The batch schedule fired around the clock, so each board batch ran every 8 hours. The owner judged that few new jobs appear overnight in India. Employer posting times are only partly known, so the overnight gap was judged from the available data and not measured exactly `[INFERRED]`.
- **Decision**: Batch pulls run only during the Indian daytime and evening, and missed overnight slots are not replayed.
- **Cost**: Jobs posted overnight are picked up the next morning, up to about 10 hours later than before.
- **Evidence**: private ops tooling.

### ADR-026: Self-host mode lives in the monorepo

- **Date / status**: 2026-11-29 / Accepted (supersedes ADR-004)
- **Context**: The original self-host application was parked (ADR-004), and the hosted service and a self-hosted install risked drifting into two products.
- **Decision**: One public monorepo (`api/`, `web/`, `seeder/`, `extension/`) builds both. Behaviour switches by mode: `SELFHOST=1` for the API (which loads `api/schema.selfhost.sql` and mounts only the routes a single user needs), `VITE_APP_MODE=selfhosted` for the web app, and `CRAWLER_MODE=selfhost` for the seeder (`seeder/selfhost_runner.py`). A host bridge (`bridge/bridge.mjs`) lets the install use a locally installed AI command-line tool. The compose file, scripts and bridge are at the top level.
- **Cost**: Every change must keep both modes working; the selfhost schema and the hosted schema are two files that must move together.
- **Evidence**: `api/docs/SELFHOST.md`, `docs/ARCHITECTURE.md`, `docs/BRIDGE_SECURITY.md`, `docker-compose.yml`.
