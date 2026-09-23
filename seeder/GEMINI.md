# CareerAgent Seeder (User 0) — AI Agent Context & Developer Guide

You are working on **`career-agent-seeder`**, the autonomous, 24/7 background job discovery, enrichment, and seeding engine for the CareerAgent ecosystem.

---

## 🎯 High-Level Purpose & Ecosystem Architecture

1. **`career-agent-seeder` (This Repo)**: Autonomous crawler running on a Raspberry Pi 5 (ARM64) behind a ProtonVPN WireGuard tunnel. Discovers all active job postings unfiltered across 127+ companies, retrieves full JDs using a 2-Tier content retriever (Fast HTTP + Playwright fallback), extracts factual structured metadata using local AI CLI (`claude -p` / `agy -p`), and pushes enriched batches to the central API.
2. **`career-agent-api` (`api.careeragent.fyi`)**: Central crowdsourced job intelligence backend. Exposes `POST /v1/jobs/check` (bulk SHA-256 fingerprint check) and `POST /v1/jobs` (ingestion endpoint).
3. **`career-agent`**: The user-facing single-user desktop client (FastAPI + React + Chrome Extension) that consumes jobs from the central API.

---

## 📂 Codebase Map

- **`runner.py`**:
  - The central async orchestrator.
  - Phase 1: Unfiltered board discovery via `sources/bridge.mjs`.
  - Phase 2: Deduplication against local SQLite cache (`.data/seeder.db`).
  - Phase 3: Deduplication against central API (`POST /v1/jobs/check`).
  - Phase 4: Concurrent worker queue (`asyncio.Queue`) with per-domain polite rate limiting (`DomainRateLimiter`).
  - Phase 5: Batched ingestion push to `POST /v1/jobs` (unless `--no-push` is passed).
- **`fetcher/jd_fetcher.py`**:
  - **Tier 1 (`fetch_jd_http`)**: Fast async HTTP GET (< 150ms) using browser headers and schema.org JSON-LD parsing.
  - **Tier 2 (`fetch_jd_playwright_sync`)**: Headless Chromium fallback via `sources/fetch-playwright.mjs` for SPAs (e.g. TCS iBegin, Oracle Cloud) that require client-side JS rendering.
  - `compute_job_fingerprint(url, title)`: Deterministic SHA-256 hash `SHA256(canonical_url + "|" + normalized_title)`.
  - `canonicalize_url(url)`: Normalizes URLs, stripping UTM/tracking parameters.
  - `normalize_title(title)`: Collapses whitespace, lowercases, removes location/req tags in brackets.
  - `classify_liveness(text)`: Classifies text as `active` | `expired` | `uncertain`.
- **`extractor/ai_extractor.py`**:
  - `extract_job_metadata(raw_description, title, company)`: Calls local CLI in headless print mode (`claude -p` with automatic fallback to `agy -p`).
  - Strictly enforces the OpenAPI `StructuredMetadata` schema:
    `yoe_min`, `yoe_max`, `seniority`, `tech_stack`, `required_skills`, `remote_policy`, `location_restrictions`, `clearance_required`, `visa_sponsorship`, `salary_min`, `salary_max`, `currency`.
- **`database/db.py`**:
  - Lightweight SQLite persistence layer (`.data/seeder.db`).
  - Table: `seeded_jobs` (`fingerprint`, `company`, `title`, `url`, `location`, `workplace`, `raw_description`, `structured_metadata`, `status`, `created_at`, `updated_at`).
- **`sources/`**:
  - Node.js provider adapters vendored for direct ATS board discovery:
    - `bridge.mjs`: Bridge called by Python with JSON arguments.
    - `fetch-playwright.mjs`: Standalone Node script for Tier 2 browser rendering.
    - `providers/`: Adapters for Lever, Greenhouse, SmartRecruiters, TCS, Infosys, Tech Mahindra, Workday, IBM, etc.
- **`providers.json`**:
  - Catalog of 127+ company targets with ATS provider configurations.
- **`Dockerfile` & `docker-compose.yml`**:
  - Multi-arch Docker setup (`python:3.12-slim-bookworm` + Node 20 + Chromium).
  - Uses `qmcgaw/gluetun` (ProtonVPN WireGuard) sidecar with `network_mode: "service:vpn"`.

---

## ⚡ Guiding Rules & Architectural Constraints

1. **User 0 Means Unfiltered**: Never apply keyword or title filters during board discovery. User 0 seeds the entire database so end users can find all jobs.
2. **Local CLI Only**: No external paid LLM APIs unless explicitly requested. Always invoke local CLI in headless print mode (`-p`). Handle session limits gracefully by falling back from `claude` to `agy`.
3. **Anti-Ban & Rate-Limit Politeness**:
   - Always route web requests through `DomainRateLimiter` (default: 1.0s cooldown per unique domain).
   - Even when running 4–6 concurrent workers, no single employer domain must be flooded with requests.
4. **Deterministic Fingerprints**:
   - Always use `compute_job_fingerprint(url, title)`. Any node discovering the same job must produce the exact same 64-character hex hash.
5. **Two-Tier Content Fetching**:
   - Always try Fast HTTP (Tier 1) first.
   - Only invoke Playwright (Tier 2) when HTTP returns an empty SPA shell, `uncertain`, or missing content.
   - Playwright scripts should be kept lean and close cleanly.
6. **RPi 5 / ARM64 Compatibility**:
   - Ensure all Docker dependencies, Chromium flags (`--no-sandbox`, `--disable-dev-shm-usage`), and Python packages support `linux/arm64`.

---

## 🛠️ Essential Commands

### Dev & Testing (Local)
```bash
# Test 2 jobs on Lever (Meesho) with 2 workers, without remote API push:
python3 runner.py --company "Meesho" --max-jobs 2 --concurrency 2 --no-push

# Test 2 jobs on Enterprise SPA (TCS) with Playwright fallback:
python3 runner.py --company "TCS" --max-jobs 2 --concurrency 2 --no-push

# Stage 1: Crawl boards & fetch full JDs into SQLite cache (0 AI calls):
python3 runner.py --fetch-only

# Stage 2: Enrich fetched jobs in parallel across Gemma SlotPool (31b + 26b):
python3 runner.py --enrich-only --no-push

# Run full discovery and ingestion across all targets:
python3 runner.py --concurrency 4
```

### Docker & VPN (Raspberry Pi 5)
```bash
# Copy and configure environment with ProtonVPN WireGuard private key:
cp .env.example .env

# Build and start VPN + Seeder:
docker compose up -d

# View live extraction logs:
docker compose logs -f seeder

# Verify ProtonVPN tunnel egress IP:
docker compose exec vpn wget -qO- https://ipinfo.io
```

