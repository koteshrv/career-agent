# CareerAgent Genesis Seeder (User 0)

Autonomous, rate-limited, multi-worker job discovery and extraction engine for CareerAgent. Designed to run 24/7 on a Raspberry Pi 5 (ARM64) routed through a ProtonVPN WireGuard sidecar.

---

## 🌟 Key Features

1. **Unfiltered Multi-ATS Discovery**: Connects to 290+ employer career targets (Lever, Greenhouse, SmartRecruiters, Workday, TCS, Infosys, Tech Mahindra, etc.) pulling all active postings.
2. **2-Tier Content Retriever**:
   - **Tier 1 (Fast HTTP)**: Fetches static job postings in < 150ms.
   - **Tier 2 (Playwright Fallback)**: Automatically launches headless Chromium for client-side SPAs (e.g. TCS iBegin, Oracle Cloud) to render dynamic DOM and extract hydrated descriptions.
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
| `--max-jobs <N>` | `None` | Limit total unindexed jobs to process in this run. |
| `--concurrency <N>`| `20` | Number of concurrent async workers (`SEEDER_CONCURRENCY`). |
| `--domain-delay <S>`| `1.0` | Minimum delay in seconds between requests to the same domain. |
| `--no-push` | `False` | Saves to local SQLite database only (`.data/seeder.db`), skips remote API. |
| `--api-url <URL>` | `https://api.careeragent.fyi` | Central crowdsourced API endpoint. |
| `--db-path <Path>`| `.data/seeder.db` | Local SQLite database file path. |
| `--fetch-only` | `False` | Discovery + JD fetch only; no AI calls. |
| `--enrich-only` | `False` | AI extraction of `fetched` rows, then write pending results (the enricher image's entrypoint). |
| `--scheduled` | `False` | Hourly mode: heavy boards (> `SEEDER_HEAVY_JOBS` jobs or > `SEEDER_HEAVY_SECONDS` s last time) run only every `SEEDER_HEAVY_EVERY_HOURS` hours. |
| `--sync-only` | `False` | Only write queued results (new jobs, closures, re-sightings) to Postgres or the API, then exit. |

### Environment

| Variable | Default | Used by |
| :--- | :--- | :--- |
| `DATABASE_URL` | unset | enricher: write to Postgres instead of `POST /v1/jobs` |
| `SEEDER_CLOSE_AFTER_MISSES` | `2` | a job closes after this many discovery runs without it… |
| `SEEDER_CLOSE_AFTER_HOURS` | `24` | …and at least this many hours since its board last listed it |
| `SEEDER_HEAVY_JOBS` / `SEEDER_HEAVY_SECONDS` / `SEEDER_HEAVY_EVERY_HOURS` | `2000` / `60` / `4` | `--scheduled` tiering |
| `SEEDER_BROWSER_DISCOVERY_CONCURRENCY` | `3` | `transport: browser` boards discovered at once (each launches Chromium) |

## 🌐 Enumerated boards (25k-company tier)

Besides the curated `providers.json`, the seeder loads `providers-enumerated.json`
(public ATS boards found mechanically; entries carry `tier: "enumerated"` and run
once a day, spread across the 24 hourly runs). Regenerate it:

```bash
python scripts/harvest_seed_lists.py        # board slugs from public GitHub datasets (minutes)
python scripts/discover_boards.py --cdx-only # long tail from Common Crawl (hours, resumable)
python scripts/probe_boards.py --rps 3       # verify each board once (resumable)
python scripts/probe_boards.py --emit        # -> providers-enumerated.json
```

`--tier curated|enumerated|all` picks which set a run uses.

## 🧾 Job fingerprint

A job's identity is `sha256(canonical_url)`, defined in `fetcher/fingerprint.py`.
The same rule is implemented in career-agent-api and career-agent;
`tests/fingerprint-vectors.json` is shared by all three and must stay identical.

## 🧪 Tests

```bash
node --test tests/providers/*.test.mjs   # provider modules
python tests/test_seeder.py              # fingerprint, closures, push queue, tiering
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

