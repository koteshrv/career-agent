# 06 Seeder LLD

- **Purpose**: low-level design of the job ingestion pipeline in `seeder/`: catalogs, listing pull, JD fetch, quality gate, enrichment, Postgres upsert, closure safety brakes, CLI.
- **Audience**: backend engineers and operators.
- **Source files**: `seeder/runner.py`, `seeder/selfhost_runner.py`, `seeder/sources/`, `seeder/fetcher/{jd_fetcher,jd_quality,host_tiers,host_limits,fingerprint}.py`, `seeder/extractor/ai_extractor.py`, `seeder/database/{pg,db,groups,freshness}.py`, `seeder/Dockerfile`, `seeder/AGENTS.md`, `api/schema.sql`.

The seeder crawls 1,940 curated boards (26 of them official Indian government, PSU and PSC sources) and 2,596 enumerated employer boards (4,536 in tier `all`). A Node provider layer lists jobs, a Python fetcher gets full descriptions through detail rules, HTTP, then Playwright, a quality gate rejects junk, Gemini plus rules extract metadata, and `seeder/database/pg.py` upserts straight into Postgres. A freshness engine closes jobs that disappeared from their board behind two safety brakes. There is no API write path.

> **Self-host mode.** `CRAWLER_MODE=selfhost` makes `runner.py` hand over to `seeder/selfhost_runner.py`, the crawler of a self-hosted install (Dockerfile target `selfhost`, image `ghcr.io/koteshrv/career-agent-crawler:selfhost-<version>`). It reuses the provider layer, `DomainRateLimiter`, `load_all_providers` and the JD fetch cascade, but reads the boards the user selected (`selfhost_catalog`, `selfhost_boards`), claims crawl requests from `selfhost_crawl_requests` every 10 seconds, starts a scheduled run every 12 hours by default, and records each run in `selfhost_crawl_runs`. The API owns every table; the crawler waits for `selfhost_state.schema_ready`. It sends a `CareerAgent-selfhost` User-Agent. See `docs/ARCHITECTURE.md` and `api/docs/SELFHOST.md`. The rest of this page describes the hosted pipeline.

## 1. Containers and scheduling

- The `seeder` image (`seeder/Dockerfile`, default stage) is Python 3.12 slim with Node and Playwright (Chromium). It can use an outbound proxy where a deployment needs one; it never writes to the database itself.
- The `enricher` image (`seeder/Dockerfile.enricher`) is Python only and writes Postgres. Only the enricher needs a route to the database, so the crawling container does not.
- Scheduling (timers, compose files, the enrich loop, which hosts run which shards) is deployment specific and lives in private ops tooling; this repository holds the code a scheduler calls. The hosted deployment splits the board catalog into four batches and runs one batch per scheduled slot, so each board is pulled several times a day; shard counts and worker counts are tuned per host and are not part of this design.

## 2. Sources

The Node provider layer is `seeder/sources/`.

| Group | Contents |
| --- | --- |
| `sources/*.mjs` | bridge, detail and Playwright fetchers, browser service, scan and filters |
| `sources/providers/*.mjs` | helper modules prefixed `_` (`_registry`, `_http`, `_browser`, `_slicing`, `_gov-expiry`, ...) and one plugin per ATS or employer, including the government providers |
| `sources/detail/*.mjs` | helpers prefixed `_` and the per-platform detail fetchers |
| `config/jd_rules/*.json` | declarative detail recipes run by `sources/detail/_rules.mjs` |

Provider resolution (`sources/providers/_registry.mjs`): `loadProviders` imports every non-`_` module in alphabetical order; a plugin default-exports `{ id, fetch, detect? }`; an explicit `entry.provider` wins, otherwise each `detect(entry)` is tried alphabetically and the first `true` claims the board. Malformed modules are logged and skipped. The plugin directory is the source of truth for which platforms are supported.

### 2.1 Catalog tiers

Chosen by `--tier` (`seeder/runner.py`; loader `load_all_providers`).

| Tier | File | Boards | Note |
| --- | --- | --- | --- |
| `curated` | `providers.json` | 1,940 | worldwide since 2026-11-14; Amazon is sharded by country because its API stops at 10,000 offsets |
| `enumerated` | `providers-enumerated.json` | 2,596 | mechanically found, with `skip_jd_fetch` on many entries |
| `seeded` | `providers-seeded.json` | 58,261 | opt-in only, built by `seeder/scripts/emit_seeded.py` |
| `all` | curated + enumerated | 4,536 | default |

Government sources are 26 official Indian government, PSU and PSC providers (for example BARC, BEL, BHEL, BPCL, BPSC, Coal India, DRDO RAC, GAIL, HPCL, IOCL, Kerala PSC, NABARD, NCS, NHPC, NMDC, NTPC, ONGC, Power Grid, RBI, RPSC, SAIL, TNPSC, UKPSC, UPPSC, UPSC) with HTML fixtures, tests and the shared `_gov-expiry.mjs` helper; research notes are in `seeder/docs/gov-sources-research*.md`. Notice-style providers (Employment News, SSC, IBPS, SBI CRPD, CSIR) use cached PDF text extraction, so the image installs `poppler-utils`. A curated entry wins a company-name collision, and names are de-duplicated case-insensitively because sightings are tracked per company name.

## 3. Pipeline

```mermaid
flowchart TD
  A["providers.json and providers-enumerated.json"] --> B["batches A-D by slot"]
  B --> C["rolling slice of the seeded tail"]
  C --> D["known fingerprints: skip refetch"]
  D --> E["Sharded listing pull"]
  E --> F{"failed or under 80 percent?"}
  F -->|yes| G["retry from other network exits"]
  F -->|no| H["merge: listings.jsonl"]
  G --> H
  H --> I["JD fetch: detail rule, HTTP, Playwright"]
  I --> J["jd_quality.assess"]
  J --> K["site facts, rules, Gemini batch"]
  K --> L["normalize_metadata"]
  L --> M["pg.py upsert into jobs"]
  M --> N["API embeds new jobs"]
  H --> O["freshness.py plan_run"]
  O --> P{"board or run brake?"}
  P -->|tripped| Q["no closes"]
  P -->|ok| R["status expired plus job_status_events"]
```

*Data path from catalog batching to the Postgres upsert, with the closure branch gated by the safety brakes.*

The batching, tail top-up and retry steps are driven by private ops tooling around this code. Their intent: split boards into four balanced batches; add a rolling slice of the seeded tail (including a probe mode that measures boards whose India job count was never recorded); write the fingerprints of jobs already stored so they are not refetched (incremental since the last run); pull listings in shards, and retry failed or under-80-percent boards from other network exits before falling back to the host connection. After a flush the API embeds new jobs (`POST /v1/cron/embed`, see page 04b).

## 4. JD fetch cascade

`seeder/fetcher/jd_fetcher.py`; timeouts, retry caps and the browser give-up count are in `seeder/config/jd_fetch.json` (`FETCH_CONFIG`).

1. Detail rule or platform module: `fetch_jd_detail` runs `sources/fetch-detail.mjs` with its own timeout.
2. HTTP: `fetch_jd_http`, `httpx` with JSON-LD `JobPosting` preferred.
3. Playwright: `fetch_jd_playwright`, through a Node browser service with a one-shot CLI fallback; bounded by `PLAYWRIGHT_CONCURRENCY` (default 8).

Status handling: a 405 from an iCIMS page is retried once with a plain client User-Agent; 429, 503 and 202 responses count as throttled (back off, no cache entry) and a 202 is never read as a description. Listing providers that hit 429 back off with `Retry-After`. A Darwinbox "Invalid subdomain" answer is reported as a wrong or retired tenant and not retried. The SuccessFactors tile scraper retries an empty page twice before treating it as the end of the list, because a throttled empty page made boards look shrunk and tripped the board brake.

Breakers: HTTP failures are cached for `http_failed_ttl_days` (`RULE_TTL`); after `PLAYWRIGHT_GIVE_UP` (default 10) renders with no pass for a host, browser rendering stops for it; a host with 10 or more attempts and no success in 7 days is "dead" and skipped (`fetcher/host_tiers.py`). Per-domain pacing is `DomainRateLimiter` in `runner.py` (`--domain-delay`, default 1.0 s); per-host caps come from `config/host_limits.json` through `fetcher/host_limits.py`.

The quality gate `fetcher/jd_quality.py` `assess()` rejects empty, closed, placeholder, error, loading-shell, apply-form, listing, banner, teaser and too-short text; thresholds are in `config/jd_quality.json`. Nothing is stored as an active JD without passing it.

Scraping line: real headers, Playwright and polite per-host limits are fine; the seeder never solves CAPTCHAs, never logs in and never uses credentials to reach a page (`seeder/AGENTS.md`).

## 5. Enrichment

- Site facts (`extractor/site_facts.py`) from JSON-LD and labelled lines override model output for the keys they cover.
- Rules (`extractor/rules_extract.py`) give fallback years of experience, seniority, skills and salary.
- Gemini slot pool (`extractor/ai_extractor.py`): `DEFAULT_MODELS` lists models in preference order with a per-day request quota each (the two flash-lite models have the larger quota); `GEMINI_MODELS` overrides the order. `AI_DAILY_CAP` (default 490) and `AI_TPM_CAP` (default 225000) keep it under free-tier limits; batch size is `AI_BATCH_SIZE` (default 8). Model names and quotas change with the provider; read the file.
- `normalize_metadata` validates against the v2 field contract in `seeder/docs/ENRICHMENT_V2.md`.
- Job groups: `group_id = sha1(company | title without location words | md5 of normalised description)` (`database/groups.py`); enrichment runs once per group, and the API shows one result per group. Jobs with no description, a failed quality check, or shared text across different role titles are not grouped.
- Fingerprint: SHA-256 of the canonical URL (`fetcher/fingerprint.py`); shared test vectors live in `seeder/tests/fingerprint-vectors.json` and `api/test/fingerprint-vectors.json`, so both sides compute the same id.
- Optional global ingest: with `SEEDER_GLOBAL=1`, `scripts/freshness.py build_work` keeps new jobs the India gate would reject, bounded per run (`SEEDER_GLOBAL_MAX_NEW`).

## 6. Postgres write

- `database/pg.py` upserts into `jobs` keyed on `job_fingerprint` and skips rows whose mutable columns are unchanged; skipped rows get `last_verified_at` refreshed at most every 12 hours. It connects as the `seeder_writer` role through `DATABASE_URL` and is used by the enricher container. Three kinds of write, one transaction per batch: upsert (enriched open jobs; an existing row keeps its id so job links stay stable), expire (jobs seen disappearing from their board) and verified.
- Triggers `jobs_promote_cols` and `jobs_before_write` fill promoted columns and `search_tsv` (`api/schema.sql`, see page 08).
- Legacy path: `_push_via_api` in `seeder/runner.py` posts to `/v1/jobs`, which the API does not register; it is dead code kept for the staging path.

## 7. Freshness and safety brakes

`seeder/database/freshness.py` (constants at the top of the file).

| Guard | Value | Effect |
| --- | --- | --- |
| Partial listing | below 0.5 of baseline (`PARTIAL_RATIO`, baseline of at least 5) | no closes until 3 runs agree within 20% (`PARTIAL_RELEASE_RUNS`) |
| Board brake | closes above max(20, 30% of the board's active jobs) | board held for a person unless released or proven working |
| Run brake | closes above max(2000, 5% of all active jobs) | no closes that run |
| Empty board | `EMPTY_DAYS` and `EMPTY_MIN_RUNS` of empty listings | jobs expired, reason `e` |
| Failing board | `HIDE_DAYS` and `HIDE_MIN_RUNS` hide; `EXPIRE_DAYS` and `EXPIRE_MIN_RUNS` expire | reasons `h`, `c` |
| Age expiry | `AGE_EXPIRE_DAYS` (120) for aggregator providers that never remove posts | jobs expired by age |

Close and reopen write `job_status_events` rows with reasons `u`, `c`, `e`, `r`; hides use `structured_metadata.hidden_reason = 'board_down'`; reposts are recorded in `job_reposts`; each board's run goes to `board_runs`, pruned after 90 days. A truncated listing (the source said it is not the whole board) closes nothing.

```mermaid
stateDiagram-v2
  [*] --> active: pg upsert after quality gate and enrichment
  active --> expired: missing from board, brakes allow
  expired --> active: reopen
```

*The only job states are the Postgres `jobs.status` values.*

## 8. Local state

The hosted pipeline has no SQLite work queue. The SQLite code in `database/db.py` belongs to the legacy `runner.py` staging path (`--no-push`, `--fetch-only`, `--enrich-only`), not the batch pipeline. A job that cannot be fetched is simply not upserted and is retried on a later run. Board-level failures are recorded in the per-run `boards.jsonl` (the `error` field). Pipeline runs keep per-batch folders with `listings.jsonl`, `boards.jsonl`, `known.tsv` and `enrichment_queue.jsonl`. Local state (`.data/`, `temp/`) is git-ignored; keep bulk pull data outside the repo.

## 9. `runner.py` flags

Defined at the end of `seeder/runner.py`.

| Flag | Default | Meaning |
| --- | --- | --- |
| `--limit`, `--max-jobs`, `--company` | none | restrict the sweep |
| `--tier` | `all` | `curated`, `enumerated`, `seeded`, `all` |
| `--concurrency` | 20 (`SEEDER_CONCURRENCY`) | workers |
| `--domain-delay` | 1.0 (`SEEDER_DOMAIN_DELAY`) | seconds per domain |
| `--discovery-only`, `--fetch-only`, `--enrich-only`, `--refetch`, `--sync-only` | off | run one stage |
| `--no-push` | off | keep results in SQLite only |
| `--skip-discovery`, `--scheduled` | off | resume from cache; hourly mode |
| `--api-keys`, `--api-url`, `--db-path` | env | AI keys, API URL (`CENTRAL_API_URL`), SQLite path (`DATABASE_PATH`) |
| `--url`, `--title`, `--benchmark`, `--verbose` | none | single-URL test, benchmark, logging |
| `--ai-batch-size` | 8 (`AI_BATCH_SIZE`) | jobs per prompt |

## 10. Tests

`seeder/AGENTS.md` lists the commands: `pytest -q tests` for the Python side and `node --test` over `tests/providers`, `tests/detail` and the top-level `*.test.mjs` (after `cd sources && npm ci`). The Postgres write and self-host tests need `TEST_DATABASE_URL` pointing at a throwaway database, never a live one. All fixtures are offline (`seeder/tests/fixtures/`). Pass counts change often and are not recorded here.
