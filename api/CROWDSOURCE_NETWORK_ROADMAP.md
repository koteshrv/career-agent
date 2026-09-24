# CareerAgent Crowdsourced Network & SaaS Product Roadmap

This document serves as the strategic product blueprint, architecture specification, and action plan for transitioning the CareerAgent crowdsourcing API (`career-agent-api`) from a simple raw job sharing pool into a **decentralized, processed-intelligence network**.

---

## 1. Executive Summary & Philosophy

### The Core Thesis: Processed Intelligence > Raw Scraped URLs
- Scraping raw job listings from public ATS boards is a commodity.
- **The real proprietary moat is crowdsourcing verified, structured, and processed metadata**:
  - Pre-computed AI evaluations & tech stack dealbreakers (zero-cost LLM caching).
  - Hiring velocity & ghost job detection (unprecedented candidate transparency).
  - Real-time link liveness (sentinel network killing expired jobs within minutes).
  - Application friction & custom screening question banks.

### The Reciprocal "Give-to-Get" Participation Model
- **Zero PII Guarantee**: Under no circumstances does the network collect personal information, user names, emails, resumes, tailored letters, or private application notes.
- **Opt-In / Reciprocal Value Exchange**:
  - **Network Participant Mode (Default)**: Instances contribute anonymous job metadata, liveness flags, and pipeline telemetry in exchange for instant access to the pre-processed global job cache and intelligence feed.
  - **Private Mode (Self-Hosted Opt-Out)**: Instances can disable all outbound network sync via a single toggle. The node runs 100% offline, using only local scrapers and personal LLM keys, without receiving global network stats or pre-cached evaluations.
- **Cryptographic Node Salting**:
  - Requests never log raw IP addresses or persistent user identifiers.
  - Node identity is hashed with a rotating daily salt: `sha256(client_ip + daily_secret)` to prevent vote manipulation while preserving total anonymity.

---

## 2. The 5 High-Value Non-PII Data Streams to Crowdsource

```
                    ┌─────────────────────────────────────────┐
                    │      CareerAgent Crowdsourced API       │
                    │         (Processed Intelligence)        │
                    └────────────────────┬────────────────────┘
                                         │
       ┌──────────────────┬──────────────┼──────────────┬──────────────────┐
       ▼                  ▼              ▼              ▼                  ▼
┌──────────────┐   ┌──────────────┐┌──────────────┐┌──────────────┐   ┌──────────────┐
│ 1. Funnel    │   │ 2. ATS Board ││ 3. Comp &    ││ 4. Friction  │   │ 5. Death /   │
│ Telemetry    │   │ Discovery    ││ Requirements ││ & Questions  │   │ Ghost Flags  │
│ (Response    │   │ (Extension   ││ (Extracted   ││ (Workday vs  │   │ (404 Multi-  │
│ Velocity)    │   │ Spider)      ││ Stack/YOE)   ││ Ashby Prompts│   │ confirmation)│
└──────────────┘   └──────────────┘└──────────────┘└──────────────┘   └──────────────┘
```

### Stream 1: Real-Time Hiring Reality & Funnel Telemetry (The Anti-Ghost Sentinel)
*Candidates currently apply into a black hole with no idea if an employer is actually hiring.*

- **Collected Data (Pure Anonymous Timestamps & Stages)**:
  - `job_fingerprint`: SimHash / canonical URL hash
  - `company_slug`: e.g. `"datadog"`, `"stripe"`
  - `applied_at`: ISO timestamp
  - `response_at`: Timestamp of status shift (`INTERVIEW`, `REJECTED`, `RESPONDED`)
  - `outcome`: `INTERVIEW`, `REJECTED`, `OFFER`, `GHOSTED`
  - `days_to_response`: Elapsed business days
- **Generated Network Intelligence**:
  - **Ghost Role Probability**: e.g., *"Company X has 85 applicants across 60 days with 0 interview transitions. Probability of ghost req: 92%."*
  - **Rejection Velocity**: Did rejection happen in $<2$ hours (ATS automated screen) vs $14$ days (human review)?
  - **Median Time-to-First-Screen**: *"Average time to recruiter call: 4.5 days."*

### Stream 2: Decentralized ATS Board Discovery (The Extension Spider)
*Instead of manually tracking which companies use Ashby, Greenhouse, or Lever, user browsing continuously maps the tech ecosystem.*

- **Collected Data**:
  - Discovered ATS Board URL (e.g. `https://jobs.ashbyhq.com/new-stealth-startup`)
  - Source provider: `greenhouse`, `lever`, `ashby`, `workday`, `smartrecruiters`
  - Discovered date & canonical hostname
- **Generated Network Intelligence**:
  - Automatically seeds the central scraping queue with thousands of unlisted, niche, or stealth startup career boards without manual curation.

### Stream 3: Real Market Compensation & Requirements Telemetry
*Job boards fail to structure salary and YOE because employers hide them in narrative text.*

- **Collected Data**:
  - Extracted compensation: `min_salary`, `max_salary`, `currency`, `pay_period`
  - Extracted requirements: `yoe_required`, `tech_stack: ["Go", "Kubernetes", "PostgreSQL"]`
  - Zero-token dealbreaker flags detected: `no_visas`, `country_restricted`
- **Generated Network Intelligence**:
  - Real-time empirical salary bands for exact tech stacks.
  - Granular candidate search filters: *"Show only roles paying $160k+ with true 3–5 YOE"*.

### Stream 4: Application Friction Index & Screening Question Bank
*Warn candidates before they waste 45 minutes creating another Workday account.*

- **Collected Data**:
  - ATS portal category: e.g. Ashby/Lever (1-click) vs Workday/Taleo (multi-page account creation).
  - Screening question texts: e.g. *"Why do you want to work at X?"*, *"Will you now or in the future require visa sponsorship?"*
  - Average time spent on application (minutes).
- **Generated Network Intelligence**:
  - **Friction Badges**:
    - `🟢 Low Friction (Ashby/Lever — 2 mins, No Login Required)`
    - `🔴 High Friction (Workday — Account Required, 8 Custom Essay Prompts)`
  - **Question Pre-Populator**: Enables local AI to draft candidate responses *before* opening the application link.

### Stream 5: Community Dead-Link & Scam Moderation
*Centralized crawlers have latency. Users encountering 404s detect dead jobs instantaneously.*

- **Collected Data**:
  - `job_external_id`
  - `report_reason`: `dead_link_404`, `staffing_agency_scam`, `closed_portal`, `duplicate`
  - Reporter node hash (salted)
- **Moderation Threshold ($K \ge 2$)**:
  - When 2 independent nodes report a listing dead or closed within 24 hours, the job is globally marked `EXPIRED` across the network.

---

## 3. Product Comparison: CareerAgent vs. `career-ops`

| Dimension | `career-ops` | `career-agent` + `career-agent-api` |
| :--- | :--- | :--- |
| **Philosophy** | Personal hacker CLI scripts for terminal-first developers. | Full-stack production SaaS and distributed intelligence platform. |
| **Architecture** | Node.js ESM scripts running locally on demand. | FastAPI + React 18 + PostgreSQL/SQLite + Fastify Redis API. |
| **Data Storage** | Flat Markdown (`applications.md`) and TSV files. | Relational DB, FTS5 full-text indexing, SimHash fingerprinting. |
| **UI & UX** | Local Next.js viewer reading flat files. | High-performance virtualized board (`@tanstack/react-virtual`), live modals, dark/light themes. |
| **Ingestion** | Terminal script scans. | Reverse-engineered ATS engine + Chrome Extension 1-click import. |
| **Ecosystem** | Single-user, self-contained. | Decentralized network: self-hosted nodes collaborating via centralized API. |

---

## 4. SaaS Business Strategy & Monetization (Honest Founder Reality)

### The Structural Pitfalls of Job-Seeker B2C SaaS
1. **The Inevitable Churn Curse**: Customer lifetime is structurally capped at 1–3 months (\$30–\$90 LTV). If the product works, the user gets hired and cancels. If it fails, they cancel.
2. **The Paid Ad CAC Trap**: Job search keywords on Google/Meta are among the most expensive in tech (\$5–\$15/click). Running paid ads leads to immediate negative unit economics.
3. **Free Competitors**: LinkedIn, Indeed, and Otta are free. You cannot sell "another job board."

### What People WILL Pay For
1. **Speed Advantage ("First 30 Applicants" Window)**:
   - Alerting candidates within 10 minutes of an ATS req opening (hours before it reaches LinkedIn).
   - Being in the first 25 resumes seen by the recruiter dramatically increases interview odds.
2. **Zero-Ghost Signal**:
   - Guaranteeing every job is live, verified within 24h, and matching their exact stack dealbreakers.
3. **Instant Tailored Collateral**:
   - One-click generated LaTeX resumes, cover letters, and recruiter outreach pitches.
4. **The High-LTV B2B Arbitrage (Agency Recruiters & Headhunters)**:
   - Third-party recruiters, staffing firms, and freelance developers happily pay **$150–$300/month** for real-time alerts on which companies just opened engineering reqs. B2B clients don't churn in 60 days.

### Dual-Tier Distribution Playbook
```
┌────────────────────────────────────────┐
│        CareerAgent Community           │  <-- Free / Open-Source Acquisition Engine
│  Self-hosted Docker / Local Instance   │      - Organic word-of-mouth (Reddit, HN, GitHub)
│  - Personal Gemini API key             │      - Feeds telemetry into crowdsource API
│  - Local scraping & extension clip     │      - Zero hosting/proxy costs for you
└───────────────────┬────────────────────┘
                    │ (Upgrade for convenience & speed)
                    ▼
┌────────────────────────────────────────┐
│           CareerAgent Cloud            │  <-- $19 - $29/mo Paid SaaS
│      Hosted Managed Web App            │      - Centralized 5,000+ company 24/7 scanning
│  - No Docker / zero configuration      │      - Real-time instant Telegram / Email alerts
│  - Managed Gemini AI credits included  │      - Full access to global ghost/response stats
└────────────────────────────────────────┘
```

---

## 5. Actionable Implementation Plan for `career-agent-api`

### Phase 1: Database Schema Expansion (PostgreSQL)
- [ ] **Create `hiring_telemetry` table**:
  - `job_fingerprint` (VARCHAR, INDEX)
  - `company_slug` (VARCHAR, INDEX)
  - `applied_at` (TIMESTAMPTZ)
  - `response_at` (TIMESTAMPTZ, NULLABLE)
  - `outcome` (VARCHAR: `INTERVIEW`, `REJECTED`, `OFFER`, `GHOSTED`)
  - `days_to_response` (NUMERIC)
  - `reporter_hash` (VARCHAR)
- [ ] **Create `company_intelligence` summary view/table**:
  - `company_slug` (PRIMARY KEY)
  - `total_applications` (INT)
  - `interview_count` (INT)
  - `rejection_count` (INT)
  - `ghost_score` (FLOAT: $0.0 - 1.0$)
  - `median_response_days` (NUMERIC)
- [ ] **Create `discovered_boards` table**:
  - `ats_url` (VARCHAR, UNIQUE)
  - `provider` (VARCHAR)
  - `first_seen_at` (TIMESTAMPTZ)
  - `status` (`PENDING_VERIFY`, `ACTIVE`, `DEAD`)

### Phase 2: API Endpoints
- [ ] `POST /v1/telemetry/funnel`: Submit anonymous stage transitions (`APPLIED` $\rightarrow$ `INTERVIEW` / `REJECT`).
- [ ] `GET /v1/intelligence/company/:slug`: Retrieve aggregated response velocity, ghost score, and friction tags.
- [ ] `POST /v1/boards/discover`: Receive newly spotted ATS endpoints from Chrome extension instances.
- [ ] `POST /v1/jobs/report`: Upgrade report threshold logic to auto-expire listings past 2 distinct node reports.
- [ ] **Hard Pagination Depth Limiter**: Enforce 100-result maximum depth cap on `GET /v1/jobs` with required search filter parameters.
- [ ] **GitHub OAuth Auth Endpoint**: Implement `GET /v1/auth/github` flow to issue verified `Bearer cagent_...` community API tokens.
- [ ] **Node 0 Ingestion Lockdown**: Restrict `POST /v1/jobs` exclusively to authenticated Node 0 bearer secret.

### Phase 3: Client Integration (`career-agent`)
- [ ] Add **"Community Network Participation"** toggle in CareerAgent Settings UI.
- [ ] Add **"Connect Community Pool (Sign in with GitHub)"** 1-click authentication button in Settings.
- [ ] Implement client background sync:
  - Push anonymous pipeline transitions when user updates job status.
  - Pull pre-computed company ghost scores and display them as badges on the job board.

---

## 6. Access Control, Anti-Database Scraping Defense & Sign-In Strategy

### 6.1 The Threat Model: Database Cloning & Sybil Attacks
- **Why Anonymous Hardware Hashing Fails**: Because `career-agent` desktop is open source, malicious actors can inspect the ID generation logic, randomize machine fingerprints, and bypass rate limits with rotating residential proxies to scrape the entire database in minutes.
- **Why Unbounded Pagination is Fatal**: Exposing unmetered `GET /v1/jobs?offset=1000` allows competitors to siphon months of curated, AI-enriched job data in seconds.

### 6.2 Defense Strategy: The Google/LinkedIn Hard Pagination Cap
- **Targeted Query Requirement**: `GET /v1/jobs` strictly requires structured filter parameters (`role`, `tech_stack`, `location`, `yoe_max`).
- **Hard Depth Limit (100 Results Max)**:
  - Any search query is strictly capped at a maximum depth of **100 results** (e.g. 5 pages of 20 results).
  - Any attempt to paginate deeper (`page > 5` or `offset > 100`) returns `HTTP 400 Bad Request: "Search depth limit reached. Please refine your filter criteria."`
  - Real job seekers review the top 20–40 freshest matches; only automated siphoning scripts request thousands of sequential jobs.

### 6.3 Authentication Strategy for Self-Hosted & Desktop Instances
- **The "Raycast / Tailscale" Model (Free 1-Click GitHub Connect)**:
  - Local desktop app remains 100% private and single-user. Local SQLite data never leaves the user's laptop.
  - To access the Central Community Job Pool (`api.careeragent.fyi`), the user clicks **"Connect Community Pool"** in Settings.
  - Authenticates via 1-click GitHub OAuth (takes 2 seconds).
  - Issues a free personal `Bearer cagent_...` API token saved locally in `.data/jobs.db`.
- **Benefits**:
  - **Sybil/Botnet Immune**: Scraping bots cannot mass-generate verified GitHub accounts. GitHub handles the bot defense.
  - **Fair Quota Management**: Every verified account receives a fair daily allowance (e.g., 100 targeted searches/day).
  - **Zero PII Exposure**: The token only gates search volume; the user's resume, notes, and match scores remain 100% offline in their local `.data/jobs.db`.

### 6.4 Write Access Lockdown
- `POST /v1/jobs` (Ingestion endpoint) is strictly locked down with a private Node 0 bearer secret.
- Public/desktop clients cannot write or poison the master job listings database. They can only contribute anonymous pipeline telemetry (`POST /v1/telemetry/funnel`) and newly discovered board endpoints.

