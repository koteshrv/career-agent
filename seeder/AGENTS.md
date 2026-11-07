# AGENTS.md - career-agent-seeder

Job-board enumeration, pull and enrichment pipeline for CareerAgent (careeragent.fyi). It discovers postings on ATS boards, fetches full job descriptions (JDs), extracts structured metadata, and writes to the production Postgres `jobs` table (or `POST /v1/jobs`). Read `README.md` for flags, env vars and JD-rule authoring; this file is the rules and the map.

## Layout
- `runner.py` - orchestrator and CLI (discovery, fetch, enrich, sync, closures). `load_all_providers()` reads the target lists.
- `providers.json` (curated, 1708 entries), `providers-enumerated.json` (2596 mechanically found boards), `providers-seeded.json` + `providers-seeded-review.json` (opt-in `--tier seeded`, from `scripts/emit_seeded.py`). All are runner/Dockerfile.enricher INPUTS: do not delete.
- `sources/` - Node provider layer: `bridge.mjs`, `providers/*` (listing), `detail/*` (per-platform JD fetch), `fetch-playwright.mjs`. Mirrored with career-agent's `sources/`: diff both ways before syncing either direction.
- `fetcher/` (HTTP/browser JD fetch, `jd_quality.assess`, host limits), `extractor/` (AI + rules metadata), `database/` (SQLite `db.py`, Postgres `pg.py`, freshness, geo), `config/` (JD rules, cleaning, quality, slicing, India places), `scripts/` (one-shot tools: canary, reports, push_global, harvest/probe boards), `docs/` (see `docs/README.md`).
- `Dockerfile` (seeder: Node + Chromium, runs behind VPN), `Dockerfile.enricher` (Python only, writes Postgres). `.github/workflows/docker-publish.yml` tests, then publishes both images to GHCR on push to main.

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

## Tests
```bash
python3 -m venv venv && venv/bin/pip install -r requirements.txt pytest pytest-asyncio
venv/bin/python -m pytest -q tests                       # ~95 s, ~500 tests
node --test tests/providers/*.test.mjs tests/detail/*.test.mjs tests/*.test.mjs   # ~725 tests, needs `cd sources && npm ci`
```
Offline only: fixtures live in `tests/fixtures/`. `TEST_DATABASE_URL` enables the Postgres write test in `tests/test_seeder.py`: point it at a throwaway database, never the live one. CI runs only `tests/providers/*.test.mjs` and `tests/test_seeder.py`.
Known failing on main (Nov 2026): `test_measure_script_with_mocked_call`, and the two offline-canary tests (tech-mahindra rule canary).

## Conventions and gotchas
- Provider layer change = update `tests/providers` or `tests/detail` fixtures; JD site fixes are rule files in `config/jd_rules/` (README "JD rules").
- Never store junk as an active JD: everything goes through `fetcher/jd_quality.assess`.
- Schema changes: `database/db.py` creates SQLite tables; Postgres changes ship as `docs/migrations/*.sql` applied by hand via career-agent-api's process. Do not alter the API schema from here.
- Push to main publishes images (CI). Deploy = infra pulls the new image; do not deploy from this repo.

## Keeping docs current
Any change to behavior, commands, flags, env vars, schema, provider counts, architecture or deploy steps MUST update AGENTS.md / README.md / the relevant `docs/` file in the same commit. Record status changes in `career-agent-infra/docs/STATUS.md` (coordinator-owned; propose lines to the coordinator).
