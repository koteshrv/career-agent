# CareerAgent seeder

The job-board crawler behind [CareerAgent](https://careeragent.fyi): about 4,500 public company boards (Greenhouse, Lever,
Ashby, Workday, SmartRecruiters, Darwinbox, Oracle Cloud, SuccessFactors, Indian government notices and 230 provider
adapters in all), full job descriptions through 25 platform detail rules, deterministic metadata (experience, skills,
salary, workplace, ...) and upserts into the Postgres `jobs` table that [career-agent-api](https://github.com/koteshrv/career-agent-api) serves. The web app is [career-agent-web](https://github.com/koteshrv/career-agent-web).

It runs in two ways:

- **[Run it yourself (selfhost)](#run-it-yourself-selfhost)**: the crawler of your own CareerAgent, from your own IP, for
  the boards you pick. No AI, no VPN, no accounts.
- **[Full pipeline](#full-pipeline)**: the same code as a standalone, multi-worker pipeline (discovery, JD fetch, AI
  enrichment, closure safety nets) writing to a Postgres `jobs` table. The hosted careeragent.fyi index is built this way.

Licence: [AGPL-3.0](LICENSE). Adding or fixing a provider is the main way to help: see [CONTRIBUTING.md](CONTRIBUTING.md).
Security reports: [SECURITY.md](SECURITY.md).

---

## Run it yourself (selfhost)

You normally do not start this image by hand: the [`career-agent`](https://github.com/koteshrv/career-agent) repository's `docker compose up` runs it next to the API,
web app, Postgres and Redis. What it does there (`selfhost_runner.py`, image `ghcr.io/koteshrv/career-agent-seeder:selfhost`):

1. Waits until the API has created the schema (`selfhost_state.schema_ready = true`). The API owns every table.
2. Loads the board catalog into `selfhost_catalog`: the bundled `providers.json` + `providers-enumerated.json`, then a newer
   `providers.json` from `CATALOG_URL` once a day. Offline, or a bad download, keeps what is stored. A downloaded catalog
   never re-points a board you selected (provider, URL, API, board slug or tenant): that change is skipped, logged and
   kept in the row's `extra.remote_change_skipped`; to take it, unselect the board and let the next refresh apply it.
   Every board carries
   the presets it belongs to (`config/presets.json`: India GCCs, Product & startups, FAANG-scale, IT services, BFSI,
   Remote-first, Government & PSUs, ...) in `extra->'presets'`; you pick boards or presets in the web app.
3. Every 10 s takes a queued crawl request (the web app's "Crawl now") or starts a scheduled run (every 12 h by default;
   Settings sets 0/3/6/12/24).
4. Crawls the selected boards: 3 at a time, at most one request per second per host. Every request, including those
   where an adapter or JD rule would normally send a browser identity, says `CareerAgent-selfhost/<version>`; a board
   that refuses that gets the run note `blocked: site rejects non-browser clients`. Public endpoints only: no logins, no
   CAPTCHA solving, no stealth browser. Description pages and the catalog download are never fetched from a private,
   loopback, link-local, CGNAT or cloud-metadata address (`fetcher/ip_guard.py`, checked at connect time on every
   redirect hop; the Node provider layer has the same guard in `sources/providers/_ip-guard.mjs`). A job description page is fetched only for a new job whose listing has none (platform detail rule, then plain HTTP), at most
   300 per board per run; the rest follow on later runs.
5. Stores jobs with rules-only metadata (`extractor/rules_extract.py`; no AI call at all) and expires the jobs a board that
   answered in full no longer lists (a failed, truncated or empty listing expires nothing; a job listed again reopens).
   Each run is a row in `selfhost_crawl_runs` with counts and per-board errors. While a run is active,
   `selfhost_state.crawl_progress` holds what it is doing (phase, boards done/total, the boards in flight with their
   provider, jobs seen/new so far, error count, the last 10 events such as `Fetched 2,930 jobs from Acme`), rewritten at
   every board boundary and every 2 s; it is deleted when the run ends. A listing that fails with a 429/5xx or a
   network error is tried once more.
6. Optional, off by default and done by the API, not here: AI enrichment (the hosted v2 fields, batch-wise, with a
   daily cap) and embeddings (Settings > Enrichment & embeddings). The crawler only has to keep them: a re-listing
   never replaces metadata with `schema_version: 2` (`database/pg.py` `_META`), so enriched fields survive re-crawls. The presets with their board counts are
   written to `selfhost_state.presets` (`[{id, label, description, board_count}]`) at every catalog load.

The image has no browser (483 MB instead of 3 GB). The 324 boards that list their jobs only inside a real browser are
marked `needs_browser` in the catalog and skipped with that note in the run's errors.

| env | default | |
| :--- | :--- | :--- |
| `DATABASE_URL` | (required) | the API's Postgres |
| `CRAWL_CONCURRENCY` | `3` | boards crawled at once |
| `CRAWL_DOMAIN_DELAY` | `1.0` | seconds between two requests to one host (`config/host_limits.json` can only slow a host down) |
| `CRAWL_MAX_FETCH` | `300` | description pages per board per run |
| `CRAWL_BOARD_TIMEOUT` | `600` | seconds for one board's listing |
| `CATALOG_URL` | raw GitHub URL of this repo's `providers.json` (`main` until v0.1; the v0.1 release pins it to the release tag) | empty = never download a catalog |
| `CATALOG_SHA256` | unset | the expected SHA-256 of the downloaded catalog; a mismatch keeps the stored catalog |
| `CRAWL_BROWSER_UA` | off | `1` = send a browser User-Agent where an adapter or JD rule asks for one (some sites refuse anything else). **At your own responsibility**: you then present yourself as a browser to those sites; check their terms. |

Planned after v0.1: the crawler gets its own database role (write `jobs`, `selfhost_catalog`, `selfhost_crawl_*`;
read-only on `selfhost_state` and `selfhost_boards`). Until then it uses the API's credentials.

Run it outside compose (any Postgres where the API has run its self-host migrations):

```bash
docker build --target selfhost -t ghcr.io/koteshrv/career-agent-seeder:selfhost .   # DOCKER_BUILDKIT=0 works too
docker run --rm -e DATABASE_URL=postgresql://... ghcr.io/koteshrv/career-agent-seeder:selfhost
# or from a checkout: python3 selfhost_runner.py   (CRAWLER_MODE=selfhost python3 runner.py is the same)
```

Offline test bench: `tests/fixtures/board_server.py` serves a Greenhouse and a Lever board; with
`CAREERAGENT_FIXTURE_ORIGIN=http://<host>:<port>` the provider layer reads those two APIs from it instead of the internet
(`tests/test_selfhost.py`, and the `career-agent` smoke test).

---

## Full pipeline

Autonomous, rate-limited, multi-worker job discovery and extraction engine. It runs unattended on a small server (ARM64 or x86-64), optionally with its outbound traffic routed through a VPN or proxy container.

### 🌟 Key Features

1. **Unfiltered Multi-ATS Discovery**: Two tiers of targets — 1,940 curated employer boards in `providers.json` (Lever, Greenhouse, SmartRecruiters, Workday, Jobsoid, Paylocity, Manatal, Dover, TCS, Infosys, Tech Mahindra, the Muse/Remotive/Jobicy/RemoteOK/Arbeitnow aggregators, etc.) plus 2,596 mechanically discovered public boards in `providers-enumerated.json`. `--tier curated|enumerated|all` picks which set a run uses.
2. **3-Stage Quality-Gated Content Retriever** (`fetcher/jd_fetcher.py`):
   - **Stage 1 (Platform detail fetcher)**: Per-platform job-detail endpoints return the real JD without rendering a page. Each site is a rule file in `config/jd_rules/` (25 today: SuccessFactors, Phenom, Radancy, Eightfold, Oracle Cloud, Greenhouse, Lever, SmartRecruiters, Darwinbox, TCS, Infosys, Google, ...) run by `sources/detail/_rules.mjs` — see [JD rules](#-jd-rules-adding-or-fixing-a-site).
   - **Stage 2 (Fast HTTP)**: Fetches static job postings in < 150ms.
   - **Stage 3 (Playwright fallback)**: Launches headless Chromium for client-side SPAs (e.g. TCS iBegin, Oracle Cloud) to render dynamic DOM and extract hydrated descriptions.

   Every candidate text is judged by `fetcher/jd_quality.assess()`; junk (placeholders, cookie banners, apply forms, listing pages, closed notices, truncated text) is never stored as an active JD — the next stage is tried instead.
3. **Structured Extraction**: Uses the Google AI Studio API (Gemini Flash-Lite, batched across one or more API keys) to extract structured metadata matching the OpenAPI specification (`yoe_min`, `yoe_max`, `seniority`, `tech_stack`, `required_skills`, `remote_policy`, `salary_min`, `salary_max`, `currency`).
4. **Concurrent Worker Queue & Domain Rate Limiter**:
   - Runs **4–6 concurrent workers** across jobs.
   - Enforces a strict per-domain token bucket delay (e.g. 1.0s cooldown) so no individual employer domain is hammered, preventing Cloudflare or WAF rate-limit blocks.
5. **Optional network sidecar**: outbound traffic can be bound to a VPN or proxy container (for example `network_mode: "service:vpn1"`), with a killswitch so nothing leaks if it drops. Not needed for self-hosting.

---

### 🚀 Quickstart (Local Python / Dev Mode)

#### 1. Install Dependencies
```bash
# Python dependencies
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

# Node dependencies (for ATS bridge and Playwright)
cd sources && npm install && npx playwright install chromium && cd ..
```

#### 2. Run Locally
```bash
# Test 5 jobs on a single company (e.g. Meesho) with 2 workers, without pushing to central API:
python3 runner.py --company "Meesho" --max-jobs 5 --concurrency 2 --no-push

# Test enterprise SPA portal (TCS):
python3 runner.py --company "TCS" --max-jobs 2 --concurrency 2 --no-push

# Run full discovery sweep across all companies with 4 workers:
python3 runner.py --concurrency 4
```

---

### 🐳 Deployment

Scheduling (cron or a compose file), the `.env` file and any VPN sidecar are yours to provide; for a self-hosted stack the `career-agent` front-door repo's compose file runs the self-host crawler for you. This repo builds these images:

| Image | Runs | Network |
| :--- | :--- | :--- |
| `career-agent-seeder` | board discovery + JD fetch (`--scheduled --fetch-only` from cron) | optionally behind a VPN or proxy container |
| `career-agent-enricher` | AI extraction, then writes to the Postgres `jobs` table (`DATABASE_URL`) | the API's Docker network, no VPN |

The two share one SQLite file (`/app/.data/seeder.db`), which is the work queue
between them.

---

### ⚙️ Command-Line Arguments

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--company <Name>` | `None` | Filter sweep to a single target company (e.g. `Meesho`, `TCS`). |
| `--url <URL>` | `None` | Directly test a single job posting URL (skips discovery sweep). |
| `--title <Role>` | `Job Role` | Title to pair with `--url` for AI extraction testing. |
| `--limit <N>` | `None` | Limit number of companies to scrape from `providers.json`. |
| `--tier <set>` | `all` | Which target set to run: `curated` (`providers.json`), `enumerated` (`providers-enumerated.json`) or `all`. |
| `--max-jobs <N>` | `None` | Limit total unindexed jobs to process in this run. |
| `--concurrency <N>`| `20` | Number of concurrent async workers (`SEEDER_CONCURRENCY`). |
| `--domain-delay <S>`| `1.0` | Minimum delay in seconds between requests to the same domain. |
| `--no-push` | `False` | Saves to local SQLite database only (`.data/seeder.db`), skips remote API. |
| `--api-url <URL>` | `https://api.careeragent.fyi` | Central crowdsourced API endpoint. |
| `--db-path <Path>`| `.data/seeder.db` | Local SQLite database file path. |
| `--fetch-only` | `False` | Discovery + JD fetch only; no AI calls. |
| `--refetch` | `False` | Re-fetch `discovered` rows (failed or requeued fetches) from SQLite, honouring `--company`/`--max-jobs`; no discovery, no AI. |
| `--enrich-only` | `False` | AI extraction of `fetched` rows, then write pending results (the enricher image's entrypoint). |
| `--scheduled` | `False` | Hourly mode: heavy boards (> `SEEDER_HEAVY_JOBS` jobs or > `SEEDER_HEAVY_SECONDS` s last time) run only every `SEEDER_HEAVY_EVERY_HOURS` hours. |
| `--sync-only` | `False` | Only write queued results (new jobs, closures, re-sightings) to Postgres or the API, then exit. |

#### Environment

| Variable | Default | Used by |
| :--- | :--- | :--- |
| `DATABASE_URL` | unset | enricher: write to Postgres instead of `POST /v1/jobs` |
| `CAREERAGENT_API_KEY` | unset | sent as `x-api-key` on every central-API call; must equal the API's `NODE_API_KEY` or `/v1/jobs*` answers 401 |
| `SEEDER_CLOSE_AFTER_MISSES` | `2` | a job closes after this many discovery runs without it… |
| `SEEDER_CLOSE_AFTER_HOURS` | `24` | …and at least this many hours since its board last listed it |
| `SEEDER_HEAVY_JOBS` / `SEEDER_HEAVY_SECONDS` / `SEEDER_HEAVY_EVERY_HOURS` | `2000` / `60` / `4` | `--scheduled` tiering |
| `SEEDER_BROWSER_DISCOVERY_CONCURRENCY` | `3` | `transport: browser` boards discovered at once (each launches Chromium) |
| `SEEDER_TARGET_COUNTRIES` | `config/target_countries.json` (`IN`) | Scope: India by default; extra comma-separated country/region codes whose onsite jobs also get fetched (tier 2) |
| `SEEDER_LISTING_BUDGET_MS` / `SEEDER_BRIDGE_TIMEOUT` | providers' own (240 s) / `900` | wall-clock budget of one board pull / the bridge subprocess timeout (s) |
| `NODE_API_KEY` | `CAREERAGENT_API_KEY` | `x-api-key` for `GET /v1/internal/target-countries` and `/v1/internal/jd-requests` (404 until the API ships them) |
| `PUSH_UNENRICHED` | unset | `1`/`true`: also push open `fetched` rows (no AI yet) with rules-only metadata; the row is pushed again once the AI enriches it |
| `SEEDER_CONFIG_DIR` | unset | a directory whose files override `config/` file by file (JD rules, cleaning, quality, timeouts, slicing); read at the next run |
| `CANARY_TELEGRAM_BOT_TOKEN` / `CANARY_TELEGRAM_CHAT_ID` / `CANARY_DISCORD_WEBHOOK` | unset | where `scripts/jd_canary.py` and `scripts/jd_report.py` send failures |
| `DETAIL_FETCH_TIMEOUT` / `PLAYWRIGHT_GIVE_UP` / `PLAYWRIGHT_CONCURRENCY` / `SEEDER_DOMAIN_TRIP` | `config/jd_fetch.json` | override the file's timeouts and breaker thresholds |

#### Rule-extracted attributes (`structured_metadata.rules`)

Every pushed row carries `structured_metadata.rules`, computed at push time by
`extractor/rules_extract.py` from the title, JD and location with no AI: `v`,
`yoe_min`/`yoe_max`, `seniority`, `skills` (dictionary in `config/skills.json`),
`salary_min`/`salary_max`/`currency`/`salary_period`, `workplace`,
`visa_sponsorship`, `education`, `employment_type` (keys only when found). Where
the AI left `yoe_min`+`yoe_max` or `tech_stack`+`required_skills` empty, the
rules fill them; an AI value is never overwritten.

### 📬 Where a push lands (and the missing promotion step)

Two write paths, and only one of them makes a posting searchable:

| Path | When | Lands in | Searchable? |
| :--- | :--- | :--- | :--- |
| Postgres direct (`database/pg.py`) | `DATABASE_URL` set — the enricher container | `jobs` | yes |
| `POST /v1/jobs` (`_push_via_api`) | no `DATABASE_URL` — the seeder container, any community node | `job_submissions` (`status='pending'`) | **no** |

Nothing promotes `job_submissions` into `jobs`, so a community node's
contributions never reach `GET /v1/jobs`. This is confirmed in
career-agent-api's own `SYSTEM_DESIGN.md`.

**The promotion belongs in `career-agent-api`, not here.** `job_submissions`
lives in the API's database; the only credential this repo
needs is a write-only database role granted `SELECT, INSERT, UPDATE` on `jobs`
alone (and a seeder container behind a VPN sidecar may not reach Postgres at all).
Every input a
trust rule needs (`submission_count`, `submitter_node_id` →
`client_nodes.trust_score` / `is_quarantined`, `allowed_domains`) is API-side
too.

What the API needs to add — one periodic task (a Fastify interval task in
`src/`, or a `psql` cron script next to `api/backup-postgres.sh`), batched and
idempotent, in one transaction per batch:

```sql
WITH promotable AS (
  SELECT s.* FROM job_submissions s
  LEFT JOIN client_nodes n ON n.node_id = s.submitter_node_id
  WHERE s.status = 'pending'
    AND s.raw_description IS NOT NULL
    AND length(s.raw_description) >= 200            -- an empty JD is not a posting
    AND COALESCE(n.is_quarantined, false) = false
    AND (s.submission_count >= 2                    -- two independent sightings, or
         OR COALESCE(n.trust_score, 0) >= 0.8)      -- one trusted node
  ORDER BY s.last_submitted_at
  LIMIT 500
)
INSERT INTO jobs (
  id, job_fingerprint, company, title, location, url, ats_provider, workplace_type,
  country_code, status, raw_description, cleaned_description, content_hash,
  structured_metadata, uploader_node_id, uploader_ip_hash, last_verified_at
)
SELECT gen_random_uuid(), job_fingerprint, company, title, location, url, ats_provider,
       workplace_type, country_code, 'active', raw_description, cleaned_description,
       encode(sha256(convert_to(raw_description, 'UTF8')), 'hex'), structured_metadata,
       submitter_node_id, submitter_ip_hash, now()
FROM promotable
ON CONFLICT (job_fingerprint) DO UPDATE SET
  verification_count  = jobs.verification_count + 1,
  raw_description     = COALESCE(NULLIF(jobs.raw_description, ''), EXCLUDED.raw_description),
  cleaned_description = COALESCE(jobs.cleaned_description, EXCLUDED.cleaned_description),
  country_code        = COALESCE(jobs.country_code, EXCLUDED.country_code),
  last_verified_at    = now()
  -- deliberately NOT status/title/company: a crowd push must not resurrect an
  -- expired or community-reported job, nor overwrite enriched fields.
WHERE jobs.is_flagged = false;
```

Then, in the same transaction, `UPDATE job_submissions SET status = 'verified'`
for the fingerprints just handled (`INSERT ... RETURNING job_fingerprint`
covers both the inserted and the conflicting rows), so a batch is never
promoted twice and a failed batch stays `pending`. Rows that keep failing the
`length(raw_description)` or trust predicate should be aged out to
`status = 'rejected'` by the same task rather than sitting pending forever.

### 📏 Complete boards and JD tiers

Every listing provider reports the source's own total where its API exposes one;
the bridge prints `{jobs, total_reported, truncated, slices}` and each company's
crawl lands in `crawl_runs`. A board under 95% of its reported total logs a WARN
and the run ends with a `Coverage:` summary line;
`python -m scripts.coverage_report [--db PATH] [--all]` lists the latest
incomplete boards. Workday (2,000 per query), Oracle HCM and Feishu/ByteDance
(10,000 offsets), Phenom and Eightfold PCSX split a capped query by their own
facets (`sources/providers/_slicing.mjs`) until every slice is complete.

Listings are always crawled completely; JD fetch, AI and push follow the India
gate (`india_gate` / `jd_tier` in `database/geo.py`): 1 India or remote open to
India, 2 no usable location yet ("Unknown", "3 Locations": fetched, then judged on
the JD and the detail module's `locations`) or onsite in a non-India target country,
3 the rest. A tier-3 listing is stored as status `listed` (no fetch, no AI, no push)
until a `jd_requests` row (or the hosted API's `GET /v1/internal/jd-requests`) asks
for it or its country becomes a target; each run also sets aside stored rows the gate
now rejects (`retier_open_rows`). Indian places come from `config/india_places.json`,
built by `scripts/build_india_places.py` from GeoNames; `scripts/india_gate_report.py`
shows what the gate decides on a DB.

### 🌐 Enumerated boards (25k-company tier)

Besides the curated `providers.json` (1,940 entries), the seeder loads
`providers-enumerated.json` — 2,596 live public ATS boards (~244k open jobs) found
mechanically; entries carry `tier: "enumerated"` and run once a day, spread across the
24 hourly runs. Regenerate it:

```bash
python scripts/harvest_seed_lists.py        # board slugs from public GitHub datasets (minutes)
python scripts/discover_boards.py --cdx-only # long tail from Common Crawl (hours, resumable)
python scripts/probe_boards.py --rps 3       # verify each board once (resumable)
python scripts/probe_boards.py --emit        # -> providers-enumerated.json
```

Each step appends to the gitignored `.data/discovery/` (`candidates-<platform>.jsonl`,
`probed.jsonl`, `cdx_state.json`), so a rerun resumes from the harvest and probe results
already there instead of crawling again — keep that directory to avoid a re-harvest.

### 🧩 JD rules: adding or fixing a site

Everything site-specific in the JD pipeline is config, not code:

| File | Holds | Read by |
| :--- | :--- | :--- |
| `config/jd_rules/<id>.json` | one detail fetcher: URL match, request steps, extraction, closed signals, `final`, limits, a canary job | `sources/detail/_rules.mjs` |
| `config/jd_cleaning.json` | page-chrome blocks cut at the start / end of a JD, Word-markup fragments, "Similar jobs" headings | `fetcher/jd_fetcher.clean_jd_text` |
| `config/jd_quality.json` | JD cue words, junk markers (closed / placeholder / listing / nav ...), every threshold | `fetcher/jd_quality.assess` |
| `config/jd_fetch.json` | detail / HTTP / Playwright timeouts, `PLAYWRIGHT_GIVE_UP`, the per-domain breaker (env vars still win) | `fetcher/jd_fetcher.py`, `runner.py` |
| `config/slicing.json` | per-provider result caps and facet order for cap-beating slicing | `sources/providers/_slicing.mjs` |

Each file is read once per process. Set `SEEDER_CONFIG_DIR=/some/dir` and a file there
(same relative path, e.g. `jd_rules/phenom.json`) overrides the repo's copy — so a
broken site can be fixed on the host without a code deploy; the next run picks it up.
`config/schema.json` describes every file; keys starting with `_` are comments.

#### A rule file

```json
{
  "id": "phenom",
  "match": {
    "url": [["^https://[^/?#]+(?:/[^/?#]+)*/[a-z]{2,8}/[a-z]{2}(?:[-_][a-z]{2})?/job/[\\w-]+(?:[/?#]|$)", "i"]],
    "hosts_from_providers": ["phenom"],
    "gate": "host_or_provider"
  },
  "steps": [{"url": "{url}", "as": "text", "headers": {"user-agent": "{ua_browser}"}, "redirect": "error", "timeout_ms": 15000, "retries": 1}],
  "closed_status": [404, 410],
  "final": true,
  "extract": {
    "sources": {"ddo": {"after": "phApp.ddo = ", "path": "jobDetail"}},
    "record": "@ddo",
    "checks": [
      {"null_unless": {"path": "."}},
      {"closed_if": {"any": [{"not": {"path": "data.job"}}, {"path": "hits", "eq": 0}]}}
    ],
    "text": {"title": "data.job.title", "body": [{"first": ["data.job.description", "data.job.ml_Description"]}]}
  },
  "canary": {"url": "https://careers.allianz.com/global/en/job/100029/Customer-Care-Advisor", "expect_min_chars": 1000,
             "fixture": "tests/fixtures/detail/phenom-job.html", "fixture_min_chars": 5012}
}
```

- **`match`** — `url` regexes on the whole URL, or `scheme` / `host` / `path` / `hash` regexes and
  required `query` params; named groups (`(?<id>\d+)`) and query params become vars. `hosts`
  (plus `hosts_from_providers`, read from `providers.json`) is what `jd_fetcher.py` routes on;
  `gate` adds a host check: `host`, `host_or_provider` (or the row's `ats_provider` is this id),
  `provider_or_unclaimed_host`. A regex is `"pattern"` or `["pattern", "flags"]` (JavaScript syntax).
- **`vars`** — derived vars: `{"from": "code", "decode": true, "replace": [["/", "_"]], "encode": true}` (`base64: true` decodes first),
  `{"template": "ById;Id=\"{id}\",siteNumber={site}"}`, or a `provider_lookup` into `providers.json`.
  Built in: `{url}`, `{origin}`, `{host}`, `{hostname}`, `{url_nohash}`, `{url_noquery}`, `{ua_browser}`, `{ua_macos}`.
- **`steps`** — requests in order: `url` (`{var}`, `{var|uri}` to percent-encode), `query` (empty values
  dropped), `method`, `headers`, `body` (`"string"`, `{"json": {...}}` or `{"form": {...}}`), `redirect`,
  `timeout_ms`, `retries`, `as` (`json` default, `text`). `save` copies a value from a response into a
  var and `require` stops (no answer) when it is missing — e.g. a token step before the API call.
- **`closed_status`** / **`closed_on_redirect`** — HTTP answers that mean the posting is gone.
- **`extract`** — `sources` read the last response: `jsonld`, `after` (JSON object after a marker,
  e.g. `phApp.ddo = `), `regex` (+ `decode_entities`, `json`: `__NEXT_DATA__`, `data-react-props`),
  `elements` (inner HTML of matching elements, `drop` nested ones), `between` two markers, `page_text`.
  `record` picks the object paths are relative to (`@name` = a source, `@body`, `@job`, `@vars`).
  `checks` run in order: `null_unless` (not the shape we know: let the page tiers try), `closed_if`,
  `error_unless`. `text` (or a list of fallbacks) = `title` + `head` + `body` + `tail`, built only when
  the body is non-empty; a part is a path, or `{path, html, heading, heading_path, format: "Label: {}",
  template, first: [...], facts: [...], each, entries, list: "bullets", join, required, ...}`.
  `closed_flag` marks a text as closed; `closed_if_empty` is checked when no text came out.
- **`final`** — the response is everything the platform publishes for the posting, so an empty JD
  is an answer (`bad:source_empty`), not a reason to render the page in Playwright.
- **`limits`** — `timeout_ms` / `browser_timeout_ms` / `max_chars` for this site's whole detail call.
- **`canary`** — one known-good live job, and the saved response the offline canary parses.

`"plugin": true` keeps a site's flow in `sources/detail/<id>.mjs` for what a recipe cannot say
(Tech Mahindra's WebForms session postback, TCS's 401 CSRF handshake, Darwinbox's paging until the id
appears, Google's batchexecute envelope, Greenhouse's board lookup by company). Plugins read every id
and string from their rule's `params` and build text with the rule's `extract.text`.

#### Add or fix a site

1. Save a real response (the API JSON or page HTML) under `tests/fixtures/detail/`, contact data removed.
2. Write or edit `config/jd_rules/<id>.json` (copy the closest existing rule); a new id needs no code.
3. Validate, then parse the fixture offline:
   ```bash
   python -m scripts.validate_rules                     # schema + JS compile; exit 1 on any problem
   node sources/fetch-detail.mjs --fixtures | python -m json.tool | less
   node sources/fetch-detail.mjs '{"url": "<a job url>"}'   # one live fetch through the rule
   ```
4. Run the canary for it, offline and live:
   ```bash
   python -m scripts.jd_canary --offline --provider <id>
   python -m scripts.jd_canary --provider <id> --no-alert
   ```

`runner.py` validates all of config/ at startup and exits on any error, so a broken file fails
loudly instead of mis-extracting a night's postings.

#### Canary and alerts

`python -m scripts.jd_canary` checks every rule's canary job live (it must answer via that rule
with a JD that passes the quality gate and reaches `expect_min_chars`; shorter is `DEGRADED`) plus
the page-tier entries in `scripts/jd_canary.json`. On any FAIL / DEGRADED it exits 1 and sends the
failing lines to Telegram (`CANARY_TELEGRAM_BOT_TOKEN`, `CANARY_TELEGRAM_CHAT_ID`) and/or a Discord
webhook (`CANARY_DISCORD_WEBHOOK`); when everything passes nothing is sent. `--offline` parses the
saved fixtures instead (CI; `tests/` is not in the image). A canary that shows `expired` needs a new
`canary.url`. `python -m scripts.jd_report` flags (and alerts on) a provider/host whose pass rate fell
more than 15 points since its previous run.

Cron lines (not installed):

```cron
30 3 * * * cd /path/to/career-agent-seeder && set -a && . ./.env && set +a && python -m scripts.jd_canary >> .data/logs/jd_canary.log 2>&1
45 3 * * * cd /path/to/career-agent-seeder && set -a && . ./.env && set +a && python -m scripts.jd_report --since 24h >> .data/logs/jd_report.log 2>&1
```

### 🧹 JD quality gate

`fetcher/jd_quality.assess(text)` decides whether a stored or freshly fetched text is
really a job description (reasons: `placeholder`, `closed_posting`, `apply_form`,
`listing_page`, `banner_only`, `teaser`, `too_short`, `escaped_html`, `truncated_cap`, …).
It gates every fetch, and the same rule audits what is already in the database:

```bash
python scripts/export_bad_jds.py --db .data/seeder.db --out reports/bad_jds.json  # read-only audit
python scripts/requeue_bad_jds.py --db .data/seeder.db --from reports/bad_jds.json --apply
python runner.py --refetch          # re-fetch the requeued rows
```

`requeue_bad_jds.py` is a dry run until `--apply`; closed postings are expired instead
of requeued, and entity-escaped text is decoded in place without a refetch.

### 🧾 Job fingerprint

A job's identity is `sha256(canonical_url)`, defined in `fetcher/fingerprint.py`.
The same rule is implemented in career-agent-api and career-agent;
`tests/fingerprint-vectors.json` is shared by all three and must stay identical.

### 🧪 Tests

```bash
python -m pytest tests/ -q                                    # ~500 tests: fingerprint, closures, push
                                                              # queue, tiering, fetcher, enricher,
                                                              # JD quality, config, canary, discovery scripts
node --test tests/providers/*.test.mjs tests/detail/*.test.mjs tests/*.test.mjs  # ~1,100 tests: provider + detail rules
# Postgres write path too (empty DB with career-agent-api's schema):
TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/db python tests/test_seeder.py
# self-host crawler, against a THROWAWAY Postgres (each test makes and drops its own schema):
TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/postgres python -m pytest -q tests/test_selfhost.py
```

To merge old seeder databases into one with the current fingerprint rule:
`python3 scripts/merge_seeder_dbs.py --out merged.db data/seeder.db data1/seeder.db ...`

---

### 🔍 Inspecting the Local SQLite Database

Jobs and structured AI metadata are persisted in SQLite at `.data/seeder.db` (or `./data/seeder.db` on host):

```bash
# Option A: Prettified JSON summary via Python (no external tools needed)
python3 -c "
import sqlite3, json
conn = sqlite3.connect('.data/seeder.db')
c = conn.cursor()
total = c.execute('SELECT count(*) FROM seeded_jobs').fetchone()[0]
print(f'Total Jobs in DB: {total}\n' + '='*50)

for company, title, url, meta in c.execute('SELECT company, title, url, structured_metadata FROM seeded_jobs LIMIT 5'):
    print(f'🏢 Company: {company} | 💼 Title: {title}')
    print(f'🔗 URL: {url}')
    if meta:
        print('📋 AI Metadata:', json.dumps(json.loads(meta), indent=2))
    print('-'*50)
"

# Option B: Tabular CLI view
sqlite3 -header -column .data/seeder.db "SELECT id, company, title, workplace, created_at FROM seeded_jobs;"
```


### Government sources

26 official Indian government, PSU and public-service-commission sources are curated providers (RBI, UPSC, NMDC, NTPC, BHEL, ONGC, GAIL, NHPC, Coal India, HPCL, SAIL, UKPSC, HPSC, NCS and others), each `sources/providers/<name>.mjs` with fixtures in `tests/fixtures/`. They run in the normal four pipeline batches. Rules: a known closing date keeps a job open until the end of that day; with none it stays open while listed, capped at 6 months from its posted date (`sources/providers/_gov-expiry.mjs`). A missing or broken robots.txt means allowed; only real Disallow rules bind (HPSC `/Portals/` is link-only, never fetched). RBI needs a headed Chrome and uses Xvfb when there is no display (installed in the Dockerfile); it returns 0 jobs if it meets a captcha. NMDC replays the site's own API request headers; NCS reads the rendered cards, so it depends on CSS class names. Research: `docs/gov-sources-research*.md`, `docs/gov-recheck/`.

### Documentation

Technical documentation is in [`docs/`](docs/README.md).

```mermaid
flowchart LR
  Boards[company boards] --> Fetch[fetcher]
  Fetch --> Extract[extractor]
  Extract --> Enrich[enricher]
  Enrich -->|"DATABASE_URL (write role)"| PG[(Postgres jobs)]
```

Commands (see above in this README): `python3 runner.py --company "Meesho" --max-jobs 5 --concurrency 2 --no-push`, `python3 runner.py --concurrency 4`, `python -m pytest tests/ -q`.

Environment variable names (examples; many more are read in code): `DATABASE_URL`, `SEEDER_CONCURRENCY`, `SEEDER_TARGET_COUNTRIES`, `GEMINI_API_KEY`, `AI_API_KEY`, `BROWSER_SERVICE_URL`, `HOST_LANE`.

Key directories: `fetcher/`, `extractor/`, `database/`, `config/`, `scripts/`, `sources/`, `tests/`, `docs/`.
