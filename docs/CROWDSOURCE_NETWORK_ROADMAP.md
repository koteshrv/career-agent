# CareerAgent Open-Source Crowdsourced Intelligence Network
## Architecture & Technical Roadmap: Deterministic Delta Sync & Zero-Cost AI Pre-Filtering

---

## 1. Executive Summary: Why This Changes Everything

Current job scrapers suffer from an expensive, redundant architectural flaw:
- **Redundant Network Scraping**: When 1,000 independent users crawl public ATS job boards (Greenhouse, Lever, Ashby, Workday), all 1,000 clients download and parse the exact same 50,000 HTML job descriptions.
- **Redundant AI Compute**: Every user spends their own LLM tokens or local compute evaluating whether their resume matches a job that requires 8 years of experience when they only have 2, or that demands an active US Security Clearance when they live in India.
- **Crawling Bottlenecks**: Full JD scraping over HTTP is heavy and easily throttled or IP-blocked by ATS boards, forcing clients to rely on weak title-only heuristic filters.

### The Breakthrough Architecture
By introducing a **Canonical Job Fingerprint** and **Master Node (User 0) Intelligence Ingestion**, the crowdsourced network transforms into a **shared, pre-computed cache**:

```
                              ┌───────────────────────────────────┐
                              │     Public ATS Career Boards      │
                              │ (Greenhouse, Lever, Ashby, etc.)  │
                              └─────────────────┬─────────────────┘
                                                │
                                    1. Scrape listing metadata
                                                ▼
                              ┌───────────────────────────────────┐
                              │  User 0 / Master Ingestion Node   │
                              │   • Computes Canonical Fingerprint│
                              │   • Fetches Raw JD ONCE           │
                              │   • Runs Structured Extraction Pass│
                              └─────────────────┬─────────────────┘
                                                │
                          2. Store Enriched Structured Metadata
                                                ▼
                              ┌───────────────────────────────────┐
                              │  CareerAgent Crowdsourced API     │
                              │      (Shared Global Registry)     │
                              │  • Exact skills & tech stack      │
                              │  • Min/Max YOE, seniority level   │
                              │  • Location, remote policy, comp  │
                              │  • Dealbreakers & clearances      │
                              └─────────────────┬─────────────────┘
                                                │
               ┌────────────────────────────────┴────────────────────────────────┐
               │ 3. Instant Delta Sync (Download pre-computed attributes)        │
               ▼                                                                 ▼
┌──────────────────────────────┐                                  ┌──────────────────────────────┐
│       Node #42 (User A)      │                                  │       Node #108 (User B)     │
│ • Checks local fingerprint   │                                  │ • Checks local fingerprint   │
│ • 95% jobs already indexed!  │                                  │ • 95% jobs already indexed!  │
│ • Fetches 0 JDs over HTTP    │                                  │ • Fetches 0 JDs over HTTP    │
│ • Filters via deterministic  │                                  │ • Filters via deterministic  │
│   code (Zero AI tokens spent)│                                  │   code (Zero AI tokens spent)│
└──────────────────────────────┘                                  └──────────────────────────────┘
```

---

## 2. Core Architectural Pillars

### Pillar A: Canonical Job Fingerprinting
Every job posting is assigned a deterministic, cross-client universal identifier:
```python
job_fingerprint = sha256(canonical_url + "|" + normalized_title)
```
- **URL Canonicalization**: Strips session tokens, tracking tags, and referral params (`utm_*`, `gh_src`, `source`, `ref`, `jobId` aliases).
- **Title Normalization**: Lowercases, removes trailing department/requisition codes (e.g. `Senior Backend Engineer - (Req #1092)` $\rightarrow$ `senior backend engineer`).
- **Guarantee**: If User A in Berlin and User B in Bangalore hit the same Greenhouse posting, both generate the **identical `job_fingerprint`**.

---

### Pillar B: Master Node (User 0) Extraction Pass
When a new `job_fingerprint` is first spotted on the network:
1. **Fetch Raw Content Once**: User 0 (or the first discovering node) downloads the full job description.
2. **Structured Attribute Extraction**: A fast extraction pass parses the raw text into structured JSON fields:
   ```json
   {
     "job_fingerprint": "8f3b2a1c9e4d...",
     "canonical_url": "https://boards.greenhouse.io/datadog/jobs/54321",
     "company": "Datadog",
     "title": "Senior Distributed Systems Engineer",
     "extracted_metadata": {
       "yoe_min": 5,
       "yoe_max": 8,
       "seniority": "Senior",
       "tech_stack": ["Go", "Kubernetes", "PostgreSQL", "Kafka", "Linux"],
       "required_skills": ["Distributed Systems", "High Throughput", "Low Latency"],
       "bonus_skills": ["eBPF", "Rust"],
       "remote_policy": "Remote",
       "location_restrictions": ["US", "Canada"],
       "clearance_required": false,
       "visa_sponsorship": true,
       "salary_min": 170000,
       "salary_max": 220000,
       "currency": "USD"
     },
     "liveness_status": "ACTIVE",
     "first_seen_at": "2026-09-22T06:00:00Z"
   }
   ```
3. **Network Ingestion**: This record is committed to the shared crowdsource registry.

---

### Pillar C: Instant Delta Sync & Zero-Cost Filtering for Nodes
When any user instance syncs:
1. **Delta Check**: The node checks the company's job list (e.g. 150 jobs). It queries the crowdsource registry with the 150 fingerprints.
2. **Instant Pre-fill**: For the 145 jobs already in the network cache, the node immediately receives the structured metadata **without scraping 145 separate web pages**.
3. **Deterministic Filtering (Zero AI Tokens)**:
   - Does candidate have 3 YoE? $\rightarrow$ Drop jobs where `yoe_min > 4` (**Dropped instantly in memory via pure Python/TypeScript**).
   - Does candidate need remote or local? $\rightarrow$ Drop out-of-region jobs.
   - Does candidate specialize in Python/Go? $\rightarrow$ Drop pure C#/.NET roles.
   - **Result**: 85% to 90% of jobs are filtered out without invoking an LLM.
4. **Targeted AI Scoring**: Only the remaining 10–15 high-match jobs ever need candidate-specific semantic scoring (e.g. Gemini / Cerebras / local CLI).

---

## 3. The Open-Source "Give-to-Get" Network Dynamics

### Why Users Choose to Join the Network
| Solo / Offline Instance | In the Crowdsource Network |
| :--- | :--- |
| Crawls 50 boards one by one (15–25 minutes) | Instant delta sync from shared cache (< 5 seconds) |
| Hits ATS IP rate limits & CAPTCHAs | Zero rate limits (data already pulled by network) |
| Spends 500k–1M AI tokens per sync | Spends 0 tokens on 90% of jobs (pre-filtered via tags) |
| Applies to dead/closed jobs without knowing | Real-time sentinel flags dead jobs within minutes |
| High CPU/battery consumption on client | Lightweight, fast client execution |

### Reciprocal Contributions (What Nodes Send Back)
1. **New Job Alerts**: When a node finds a `job_fingerprint` not in the central cache, it submits the raw URL for indexing.
2. **Liveness Heartbeats**: When a node attempts to visit an application link and receives a `404 Not Found` or `"Job Closed"`, it posts a dead-link flag. Two distinct node reports automatically mark the job as `EXPIRED` network-wide.
3. **Application Funnel Telemetry (Non-PII)**: Anonymized response time (e.g. `applied_at` $\rightarrow$ `rejected_at`: 3 days) to expose ghost jobs and hiring velocity.

---

## 4. Privacy & Zero-PII Guarantee

Being an open-source project, transparency is paramount:
1. **No User Data Collected**:
   - **Never collected**: Resumes, candidate names, email addresses, phone numbers, location, portfolio links, or tailored application materials.
   - **Never collected**: Which specific jobs an identified user applied to.
2. **Cryptographic Node Anonymity**:
   - Outbound requests are signed with a rotating daily salt: `sha256(client_ip + daily_secret)`.
   - The central API cannot track an individual user's activity over time.
3. **Opt-Out Freedom**:
   - A single setting toggle: `Settings -> Community Network Participation: [Off]`.
   - Users who disable it run in pure offline mode (local scrapers + local LLMs only).

---

## 5. Implementation Milestones

### Phase 1: Canonical Fingerprint & Schema Design (API + Client)
- [ ] Implement `generate_canonical_fingerprint(url, title)` utility in both backend and API.
- [ ] Add `job_fingerprint` indexed column to `jobs` and `crowdsource_jobs` tables.
- [ ] Add `structured_metadata` (JSONB) column for extracted skills, YoE, remote policy, and compensation.

### Phase 2: User 0 / Master Extraction Pipeline
- [ ] Create automated extraction prompt/parser using lightweight models (`qwen-3.8-27b`, `gemini-flash`).
- [ ] Build ingestion worker on `career-agent-api` to process incoming unindexed fingerprints.
- [ ] Store normalized tech stack and YoE requirements.

### Phase 3: Client Delta Sync Integration (`career-agent`)
- [ ] Update `backend/services/api_engine.py` to perform bulk fingerprint lookups before fetching full JDs.
- [ ] If metadata exists in network cache:
  - Populate job record immediately.
  - Run Level 1–4 deterministic code filters (YoE, tech stack, clearance, location).
- [ ] Only fetch full JD over HTTP for genuinely new or unindexed postings.
- [ ] Fall back cleanly to local scraping if network is unreachable or disabled.

### Phase 4: Frontend UI Badges & Network Transparency
- [ ] Show **"Cached via Network"** badge on jobs pre-fetched from the shared registry.
- [ ] Display token and time savings telemetry on Dashboard (*"Network saved 1,420 HTTP requests & ~480k AI tokens this week"*).
- [ ] Add clear Network Participation privacy policy & toggle in Settings.

---

## 6. Deployment Topologies: Standard Client vs. Community Seeder Node
## 6. Network Genesis & Ingestion Pipeline (Operator / User 0)

CareerAgent supports two deployment profiles via Docker:
To solve the initial cold-start problem before organic user traffic reaches scale, the network utilizes a **Genesis Ingestion Pipeline (User 0)**.

### Profile 1: Standard Interactive Client (Default)
- Runs the `backend`, which serves both the API and the `web/` UI.
- Pulls pre-computed job intelligence from the crowdsourced network on sync.
- Light resource footprint (<250MB RAM).
### How it Works:
- **Standard Users**: Run the standard client app (`docker compose up`), enjoying instant delta syncs without scraping or running background daemons.
- **Operator / Genesis Node (User 0)**: Runs in headless mode to continuously crawl master ATS company boards, fetch full JDs via the 2-tier HTTP $\rightarrow$ Playwright fallback, extract metadata, and seed `api.careeragent.fyi`.
- **Self-Sustaining Flywheel**: Once the active user base grows, organic user queries and updates naturally maintain the global cache, making continuous central scraping unnecessary.

### Profile 2: Background Seeder Node ("Power / Sentinel Node")
Designed for **User 0** and homelab/server enthusiasts who wish to contribute compute to the decentralized community:
- Runs in headless mode (no web UI needed).
- Continuously crawls target ATS company boards on a configurable schedule (e.g. every 4–6 hours).
- Executes the resilient 2-tier content retriever (HTTP Fast-Path $\rightarrow$ Playwright fallback for SPAs/Cloudflare).
- Runs AI structured attribute extraction and pushes newly spotted jobs to the network registry (`api.careeragent.fyi`).
- Can optionally route through ProtonVPN via Gluetun for IP protection.

#### Docker Compose Configuration for Seeder Node (`docker-compose.seeder.yml`):
#### Genesis Seeder Configuration (`docker-compose.seeder.yml`):
```yaml
version: "3.8"

services:
  # Optional VPN sidecar for IP protection
  gluetun:
    image: qmcgaw/gluetun
    container_name: seeder-vpn
    cap_add:
      - NET_ADMIN
    environment:
      - VPN_SERVICE_PROVIDER=protonvpn
      - OPENVPN_USER=${PROTON_USER}
      - OPENVPN_PASSWORD=${PROTON_PASS}
    restart: unless-stopped

  # Headless Seeder Runner
  # Headless Genesis Seeder Runner
  seeder:
    image: ghcr.io/koteshrv/career-agent-backend:main
    container_name: career-agent-seeder
    network_mode: "service:gluetun"
    environment:
      - SEED_MODE=true
      - SEED_INTERVAL_HOURS=6
      - CROWDSOURCE_API_URL=https://api.careeragent.fyi
      - AI_MODE=cerebras
      - CEREBRAS_API_KEY=${CEREBRAS_API_KEY}
    volumes:
      - ./data:/app/data
    command: ["python", "-m", "backend.seed_runner", "--loop"]
    restart: unless-stopped
```

