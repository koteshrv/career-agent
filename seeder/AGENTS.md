# AGENTS.md - career-agent-seeder

Job-board enumeration, pull and enrichment pipeline for CareerAgent (careeragent.fyi). It discovers postings on ATS boards, fetches full job descriptions (JDs), extracts structured metadata, and writes to the production Postgres `jobs` table (or `POST /v1/jobs`). Read `README.md` for flags, env vars and JD-rule authoring; this file is the rules and the map.

## Layout
- `runner.py` - orchestrator and CLI (discovery, fetch, enrich, sync, closures). `load_all_providers()` reads the target lists.
- `providers.json` (curated, 1940 entries, 26 of them official Indian government/PSU/PSC sources, see `docs/gov-sources-research.md`; India-only filters removed 2026-11-14 = worldwide; Amazon sharded by country as the API stops at 10,000 offsets), `providers-enumerated.json` (2596 mechanically found boards), `providers-seeded.json` + `providers-seeded-review.json` (opt-in `--tier seeded`, from `scripts/emit_seeded.py`). All are runner/Dockerfile.enricher INPUTS: do not delete.
- `sources/` - Node provider layer: `bridge.mjs`, `providers/*` (listing), `detail/*` (per-platform JD fetch), `fetch-playwright.mjs`. Mirrored with career-agent's `sources/`: diff both ways before syncing either direction.
- `fetcher/` (HTTP/browser JD fetch, `jd_quality.assess`, host limits), `extractor/` (AI + rules metadata), `database/` (SQLite `db.py`, Postgres `pg.py`, freshness, geo), `config/` (JD rules, cleaning, quality, slicing, India places), `scripts/` (one-shot tools: canary, reports, push_global, harvest/probe boards), `docs/` (see `docs/README.md`).
- `Dockerfile` (default/last stage = seeder: Node + Chromium, runs behind VPN; `--target selfhost` = the self-host crawler, see below), `Dockerfile.enricher` (Python only, writes Postgres). `.github/workflows/docker-publish.yml` tests, then publishes the seeder and enricher images to GHCR on push to main (it does not build the selfhost target yet).
- `selfhost_runner.py` + `config/presets.json` - the self-host crawler (below). `tests/fixtures/board_server.py` + `selfhost_boards.json` - offline Greenhouse/Lever boards; `tests/fixtures/selfhost_schema.sql` - throwaway test schema (contract tables + the API's jobs DDL, copied: re-copy when the API's jobs DDL changes).

## How the pipeline runs
Compose files, cron, the supervisor (`careeragent-supervisor.service`), the enrich loop and the worldwide pull live in **career-agent-infra** (`SEEDER_PIPELINE.md`, `pipeline/`, `supervisor/`), not here. This repo is the code those call. Work queue between stages is the SQLite file `.data/seeder.db` (`--fetch-only` / `--refetch` / `--enrich-only` / `--sync-only`).

## Pause rules (set by the owner, check before starting any run)
- `~/careeragent-data/GLOBAL_STOP` stops the worldwide pull after the current chunk; the supervisor will not start `careeragent-global.service` while it exists. (Older notes call this a `STOP` file in `/mnt/wd-4tb/claude/global/`; infra scripts now check `GLOBAL_STOP`.)
- `~/careeragent-data/SUPERVISOR_PAUSE` makes the supervisor report only.
- Do not restart, kill or redeploy pipeline services as a side effect of code work. Never run a live pull to "test".

## Scraping line (owner decision)
Browser-like workarounds (real headers, Playwright, polite per-host limits in `config/host_limits.json`) and VPN rotation / retry from a new IP are OK. Never solve CAPTCHAs, never log in, never use credentials to reach a page.

## Data
Local state is ignored by git: `.data/` (SQLite `seeder.db`, raw dumps), `temp/`. Bulk pull data lives outside the repo in `~/careeragent-data/` (and the Pi share). Never commit `.env`, DBs, or API keys (`GEMINI_API_KEYS`, `CAREERAGENT_API_KEY`, `DATABASE_URL`). Env var list: README "Environment" plus `grep os.environ`.

## Self-host crawler (`CRAWLER_MODE=selfhost`, image `ghcr.io/koteshrv/career-agent-seeder:selfhost`)
The crawler of a self-hosted CareerAgent (self-host contract sections 5-6; README "Run it yourself"). `selfhost_runner.py` reuses `runner.DomainRateLimiter` / `load_all_providers`, `sources/bridge.mjs`, `fetcher.fetch_jd_two_tier(allow_playwright=False)`, `scripts/freshness.to_row` (rules-only metadata) and `database/pg.py` upserts; it never calls AI. The API owns ALL DDL (`selfhost_*` tables, `schema_ready`): never create or alter tables from here. Writes only `jobs`, `selfhost_catalog` (never rows with `source='custom'`; rows without `extra.entry` are crawled from url/api/provider), `selfhost_crawl_runs`, `selfhost_state.presets` (`[{id,label,description,board_count}]`, contract addendum) and `selfhost_state.crawl_progress` (live run state, `Progress` in selfhost_runner.py: run_id, phase queued|loading_catalog|fetching_listings|fetching_descriptions|saving|expiring, started_at, updated_at, boards_total/done, current[{board, company, provider, phase, jobs?, pages_done?, pages_total?}], jobs_seen/new/expired, errors, events[{at,text}] (last 10); heartbeat every 2 s, deleted at run end and at startup; the API treats it as stale after 60 s without a running run); claims `selfhost_crawl_requests`; reads `selfhost_state.schedule` = `{"every_hours": N}`. Board ids are company slugs. A job's board is `structured_metadata.selfhost_board` (expiry scope). Catalog safety: `local-parser` entries and `parser` blocks are dropped (a remote catalog must not run commands); `hold_selected` keeps a remote row from re-pointing a selected board (only `COSMETIC_KEYS` may change; the rest goes to `extra.remote_change_skipped`); optional `CATALOG_SHA256`; the download goes through the IP guard. `fetcher/ip_guard.py` (on when `CRAWLER_MODE=selfhost`, hosted pipeline unchanged) refuses private/loopback/link-local/CGNAT/metadata addresses at connect time on every hop of the Python page fetch, mirroring `sources/providers/_ip-guard.mjs`: keep the two range lists identical. Planned after v0.1: a crawler-only DB role (security review L7). Image: no Chromium, no Playwright/stealth packages; `needs_browser` boards are skipped with a run note (`SELFHOST_BROWSER=1` only for an image that has a browser). Hooks it added to shared code, both no-ops unless set: `CAREERAGENT_USER_AGENT` (sources/user-agent.mjs `FORCED_USER_AGENT`, enforced in `_http.mjs` over any caller's user-agent header, and `fetcher/jd_fetcher.page_user_agent`; `CRAWL_BROWSER_UA=1` restores browser identities; a refused listing or page becomes the run note `blocked: site rejects non-browser clients`) and `CAREERAGENT_FIXTURE_ORIGIN` (sources/providers/_http.mjs `fixtureUrl`, offline tests only). Both are career-agent `sources/` mirror drift: port them when syncing. Without buildx, `DOCKER_BUILDKIT=0 docker build --target selfhost .` works (selfhost stages come first, so the default build is unchanged).

## Global ingest (`SEEDER_GLOBAL`, off by default)
`scripts/freshness.py build_work` drops new jobs the India gate rejects. With env `SEEDER_GLOBAL=1` it keeps them (`pick_global`), bounded per run: `SEEDER_GLOBAL_MAX_NEW` (default 50000 foreign rows; Indian rows are never capped) and `SEEDER_GLOBAL_MAX_FETCH` (default 8000 of them may need a page fetch; rows whose listing already has a usable description come first and are marked `no_fetch`). Selection is `crc32(run folder + fingerprint)`: a different slice each run, the same one on a resume; rows left out stay out of `known.tsv`. Foreign rows carry `_india=False`; `scripts/enrich_new.py` sends only `SEEDER_GLOBAL_AI_SAMPLE` (default 1 = every foreign job goes to Gemini too) of them to Gemini, the rest keep rules-only metadata. Ops side (env wiring, tail 3000 boards, what to watch): career-agent-infra `docs/TWO_HOST.md` "Global ingest". Tests: `python3 -m unittest tests.test_global_flag` (needs the seeder image's deps: httpx, bs4).

## Tests
```bash
python3 -m venv venv && venv/bin/pip install -r requirements.txt pytest pytest-asyncio
venv/bin/python -m pytest -q tests                       # ~95 s, ~500 tests
node --test tests/providers/*.test.mjs tests/detail/*.test.mjs tests/*.test.mjs   # ~1,100 tests, needs `cd sources && npm ci`
```
Self-host: `TEST_DATABASE_URL=<throwaway pg> venv/bin/python -m pytest -q tests/test_selfhost.py` (each test creates and drops its own schema; without the variable only the pure tests run).
Offline only: fixtures live in `tests/fixtures/`. `TEST_DATABASE_URL` enables the Postgres write test in `tests/test_seeder.py`: point it at a throwaway database, never the live one. CI runs only `tests/providers/*.test.mjs` and `tests/test_seeder.py`.
Known failing on main (Nov 2026): `test_measure_script_with_mocked_call`, `test_global_flag AiSample` (expects a 2% AI sample; the default is now 1), the two offline-canary tests (tech-mahindra rule canary); node: two eightfold routing tests and two bel-notices tests.

## Conventions and gotchas
- Provider layer change = update `tests/providers` or `tests/detail` fixtures; JD site fixes are rule files in `config/jd_rules/` (README "JD rules").
- Never store junk as an active JD: everything goes through `fetcher/jd_quality.assess`.
- Schema changes: `database/db.py` creates SQLite tables; Postgres changes ship as `docs/migrations/*.sql` applied by hand via career-agent-api's process. Do not alter the API schema from here.
- Push to main publishes images (CI). Deploy = infra pulls the new image; do not deploy from this repo.

## Keeping docs current
Any change to behavior, commands, flags, env vars, schema, provider counts, architecture or deploy steps MUST update AGENTS.md / README.md / the relevant `docs/` file in the same commit. Record status changes in `career-agent-infra/docs/STATUS.md` (coordinator-owned; propose lines to the coordinator).

## Notion documentation
The system docs live in Notion under "CareerAgent Documentation" (index page id `41a7f194-4091-818c-b7ce-fc1825500324`; page ids are listed in `career-agent-ops/.docs-staging/_publish-ledger.md`, or find them with the Notion search tool). When a change here alters what a page describes, update that Notion page in the same piece of work, not later: this repo's pages are 06 Seeder LLD (providers and counts, pipeline cadence, sources, Dockerfile) and 07 Ops and Deploy when timers change. Edit the existing page in place, keep claims tied to code (`path:line` or marked [INFERRED]/[UNKNOWN]), and set its "Last verified" date. Add a new ADR in page 11 for any decision that replaces an earlier one. If you cannot reach Notion, say so in your report and name the page that is now stale instead of skipping it.

