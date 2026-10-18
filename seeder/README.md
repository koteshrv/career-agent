# CareerAgent Genesis Seeder (User 0)

Autonomous, rate-limited, multi-worker job discovery and extraction engine for CareerAgent. Designed to run 24/7 on a Raspberry Pi 5 (ARM64) routed through a ProtonVPN WireGuard sidecar.

---

## 🌟 Key Features

1. **Unfiltered Multi-ATS Discovery**: Two tiers of targets — 307 curated employer boards in `providers.json` (Lever, Greenhouse, SmartRecruiters, Workday, Jobsoid, Paylocity, Manatal, Dover, TCS, Infosys, Tech Mahindra, the Muse/Remotive/Jobicy/RemoteOK/Arbeitnow aggregators, etc.) plus 2,138 mechanically discovered public boards in `providers-enumerated.json`. `--tier curated|enumerated|all` picks which set a run uses.
2. **3-Stage Quality-Gated Content Retriever** (`fetcher/jd_fetcher.py`):
   - **Stage 1 (Platform detail fetcher)**: Per-platform job-detail endpoints (`sources/detail/*.mjs`: Greenhouse, Lever, Darwinbox, Oracle Cloud, TCS, Amazon, Turbohire, Zwayam, Cars24, Spire2Grow) return the real JD without rendering a page.
   - **Stage 2 (Fast HTTP)**: Fetches static job postings in < 150ms.
   - **Stage 3 (Playwright fallback)**: Launches headless Chromium for client-side SPAs (e.g. TCS iBegin, Oracle Cloud) to render dynamic DOM and extract hydrated descriptions.

   Every candidate text is judged by `fetcher/jd_quality.assess()`; junk (placeholders, cookie banners, apply forms, listing pages, closed notices, truncated text) is never stored as an active JD — the next stage is tried instead.
3. **Structured Extraction**: Uses the Google AI Studio API (Gemini Flash-Lite, batched across one or more API keys) to extract structured metadata matching the OpenAPI specification (`yoe_min`, `yoe_max`, `seniority`, `tech_stack`, `required_skills`, `remote_policy`, `salary_min`, `salary_max`, `currency`).
4. **Concurrent Worker Queue & Domain Rate Limiter**:
   - Runs **4–6 concurrent workers** across jobs.
   - Enforces a strict per-domain token bucket delay (e.g. 1.0s cooldown) so no individual employer domain is hammered, preventing Cloudflare or WAF rate-limit blocks.
5. **ProtonVPN WireGuard Container Sidecar**:
   - Outbound traffic is bound directly to a `gluetun` ProtonVPN container (`network_mode: "service:vpn1"`).
   - Built-in killswitch prevents any traffic leaks if the VPN drops.

---

## 🚀 Quickstart (Local Python / Dev Mode)

### 1. Install Dependencies
```bash
# Python dependencies
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

# Node dependencies (for ATS bridge and Playwright)
cd sources && npm install && npx playwright install chromium && cd ..
```

### 2. Run Locally
```bash
# Test 5 jobs on a single company (e.g. Meesho) with 2 workers, without pushing to central API:
python3 runner.py --company "Meesho" --max-jobs 5 --concurrency 2 --no-push

# Test enterprise SPA portal (TCS):
python3 runner.py --company "TCS" --max-jobs 2 --concurrency 2 --no-push

# Run full discovery sweep across all companies with 4 workers:
python3 runner.py --concurrency 4
```

---

## 🐳 Deployment

The production compose file, `.env` template, cron schedule and runbook live in
**[career-agent-infra](https://github.com/koteshrv/career-agent-infra)**
(`seeder/` and `SEEDER_PIPELINE.md`). This repo builds two images:

| Image | Runs | Network |
| :--- | :--- | :--- |
| `career-agent-seeder` | board discovery + JD fetch (`--scheduled --fetch-only` from cron) | behind the ProtonVPN `gluetun` container |
| `career-agent-enricher` | AI extraction, then writes to the production Postgres `jobs` table (`DATABASE_URL`) | the API's Docker network, no VPN |

The two share one SQLite file (`/app/.data/seeder.db`), which is the work queue
between them.

---

## ⚙️ Command-Line Arguments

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

### Environment

| Variable | Default | Used by |
| :--- | :--- | :--- |
| `DATABASE_URL` | unset | enricher: write to Postgres instead of `POST /v1/jobs` |
| `CAREERAGENT_API_KEY` | unset | sent as `x-api-key` on every central-API call; must equal the API's `NODE_API_KEY` or `/v1/jobs*` answers 401 |
| `SEEDER_CLOSE_AFTER_MISSES` | `2` | a job closes after this many discovery runs without it… |
| `SEEDER_CLOSE_AFTER_HOURS` | `24` | …and at least this many hours since its board last listed it |
| `SEEDER_HEAVY_JOBS` / `SEEDER_HEAVY_SECONDS` / `SEEDER_HEAVY_EVERY_HOURS` | `2000` / `60` / `4` | `--scheduled` tiering |
| `SEEDER_BROWSER_DISCOVERY_CONCURRENCY` | `3` | `transport: browser` boards discovered at once (each launches Chromium) |
| `SEEDER_TARGET_COUNTRIES` | `config/target_countries.json` | JD tier 2: comma-separated country/region codes whose onsite jobs get their JD fetched at discovery |
| `SEEDER_LISTING_BUDGET_MS` / `SEEDER_BRIDGE_TIMEOUT` | providers' own (240 s) / `900` | wall-clock budget of one board pull / the bridge subprocess timeout (s) |
| `NODE_API_KEY` | `CAREERAGENT_API_KEY` | `x-api-key` for `GET /v1/internal/target-countries` and `/v1/internal/jd-requests` (404 until the API ships them) |
| `PUSH_UNENRICHED` | unset | `1`/`true`: also push open `fetched` rows (no AI yet) with rules-only metadata; the row is pushed again once the AI enriches it |

### Rule-extracted attributes (`structured_metadata.rules`)

Every pushed row carries `structured_metadata.rules`, computed at push time by
`extractor/rules_extract.py` from the title, JD and location with no AI: `v`,
`yoe_min`/`yoe_max`, `seniority`, `skills` (dictionary in `config/skills.json`),
`salary_min`/`salary_max`/`currency`/`salary_period`, `workplace`,
`visa_sponsorship`, `education`, `employment_type` (keys only when found). Where
the AI left `yoe_min`+`yoe_max` or `tech_stack`+`required_skills` empty, the
rules fill them; an AI value is never overwritten.

## 📬 Where a push lands (and the missing promotion step)

Two write paths, and only one of them makes a posting searchable:

| Path | When | Lands in | Searchable? |
| :--- | :--- | :--- | :--- |
| Postgres direct (`database/pg.py`) | `DATABASE_URL` set — the enricher container | `jobs` | yes |
| `POST /v1/jobs` (`_push_via_api`) | no `DATABASE_URL` — the seeder container, any community node | `job_submissions` (`status='pending'`) | **no** |

Nothing promotes `job_submissions` into `jobs`, so a community node's
contributions never reach `GET /v1/jobs`. This is confirmed in
career-agent-api's own `SYSTEM_DESIGN.md`.

**The promotion belongs in `career-agent-api`, not here.** `job_submissions`
lives in the API's database; the only credential this repo has
(`seeder_writer`, see `career-agent-infra/api/create-seeder-role.sh`) is granted
`SELECT, INSERT, UPDATE` on `jobs` alone, and the seeder container shares
gluetun's network namespace, so it cannot reach Postgres at all. Every input a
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

## 📏 Complete boards and JD tiers

Every listing provider reports the source's own total where its API exposes one;
the bridge prints `{jobs, total_reported, truncated, slices}` and each company's
crawl lands in `crawl_runs`. A board under 95% of its reported total logs a WARN
and the run ends with a `Coverage:` summary line;
`python -m scripts.coverage_report [--db PATH] [--all]` lists the latest
incomplete boards. Workday (2,000 per query), Oracle HCM and Feishu/ByteDance
(10,000 offsets), Phenom and Eightfold PCSX split a capped query by their own
facets (`sources/providers/_slicing.mjs`) until every slice is complete.

Listings are always crawled completely; JD fetch and AI follow `jd_tier`
(`database/geo.py`): 1 India or remote open to India, 2 onsite in a target
country (or a location that cannot be placed), 3 the rest. A new tier-3 listing
is stored as status `listed` (no fetch, no AI, no push) until a `jd_requests` row
(or the hosted API's `GET /v1/internal/jd-requests`) asks for it or its country
becomes a target.

## 🌐 Enumerated boards (25k-company tier)

Besides the curated `providers.json` (307 entries), the seeder loads
`providers-enumerated.json` — 2,138 live public ATS boards (~244k open jobs) found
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

## 🧹 JD quality gate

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

## 🧾 Job fingerprint

A job's identity is `sha256(canonical_url)`, defined in `fetcher/fingerprint.py`.
The same rule is implemented in career-agent-api and career-agent;
`tests/fingerprint-vectors.json` is shared by all three and must stay identical.

## 🧪 Tests

```bash
python -m pytest tests/ -q                                    # 195 tests: fingerprint, closures, push
                                                              # queue, tiering, fetcher, enricher,
                                                              # JD quality, discovery scripts
node --test tests/providers/*.test.mjs tests/detail/*.test.mjs tests/*.test.mjs  # 631 tests: provider + detail modules
# Postgres write path too (empty DB with career-agent-api's schema):
TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/db python tests/test_seeder.py
```

To merge old seeder databases into one with the current fingerprint rule:
`python3 scripts/merge_seeder_dbs.py --out merged.db data/seeder.db data1/seeder.db ...`

---

## 🔍 Inspecting the Local SQLite Database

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

