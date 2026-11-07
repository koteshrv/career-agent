# CareerAgent Crowdsourced Network: Architecture & Technical Roadmap

> **Stale (Nov 2026).** Written for the original free, crowdsourced design. The paid Pro plan, accounts and AI layer now exist and job ingestion goes through the seeder, not this API. Treat as history; the code and README are right.

**Document Version:** 2.0 (Pure FOSS & Public Good Commons)  
**Status:** Canonical Roadmap for `career-agent-api`  
**Philosophy:** 100% Free for Job Seekers. Zero SaaS Paywalls. Ironclad Anti-Cloning Database Protection.

---

## 1. Executive Summary & Philosophy

### The Core Thesis: Processed Community Commons > Closed Scraped Portals
- Commercial job boards are flooded with ghost listings, recruiter spam, and paywalled application tools.
- CareerAgent operates as an **autonomous, crowdsourced intelligence commons**:
  - Real-time job discovery directly from primary ATS boards (Greenhouse, Lever, Workday, Ashby, RippleHire).
  - Pre-computed factual metadata: True minimum/maximum YOE, verified tech stack, remote policy, and salary bands.
  - Decentralized discovery: Real user browsing via the Chrome Extension and self-hosted runners continuously map newly opened career portals.
  - Zero PII: Resumes, personal information, and user application notes **never leave the user's local machine**.

### The Reciprocal FOSS Model
- **No SaaS Paywalls**: No subscription tiers ($0.00 forever). The web directory (`jobs.careeragent.fyi`), the desktop client (`career-agent`), and the Chrome Extension are 100% free with all capabilities unlocked.
- **Opt-In Community Sync**:
  - **Community Contributor Mode (Default)**: Self-hosted runners and extension instances anonymously contribute newly discovered job URLs and liveness flags back to the central index.
  - **Private Mode (Self-Hosted Opt-Out)**: Instances can disable network sync with a single toggle to run 100% air-gapped.
- **Only Two Domains in the Ecosystem**:
  1. `jobs.careeragent.fyi`: Public, high-speed, zero-login search directory.
  2. `api.careeragent.fyi`: Central intelligence API and discovery tracker.
  *(Note: No `app.careeragent.fyi` domain exists. All user data, resumes, and Kanban state remain stored locally in the client's SQLite database).*

---

## 2. The 5 High-Value Non-PII Data Streams

```
                    ┌─────────────────────────────────────────┐
                    │      CareerAgent Crowdsourced API       │
                    │         (api.careeragent.fyi)           │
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
- **Collected Data (Pure Anonymous Timestamps & Status Transitions)**:
  - `job_fingerprint`: Deterministic SHA-256 hash.
  - `company_slug`: e.g. `"stripe"`, `"meesho"`.
  - `applied_at`: ISO timestamp.
  - `outcome`: `INTERVIEW`, `REJECTED`, `OFFER`, `GHOSTED`.
- **Generated Network Intelligence**:
  - **Ghost Role Warning**: Listings with 50+ applicants over 60 days with 0 interview transitions are flagged as ghost jobs.
  - **Rejection Velocity**: Flags whether rejections occur $<2$ hours (automated screen) vs $14$ days (human review).

### Stream 2: Decentralized ATS Board Discovery (The Extension Scout)
- **Collected Data**:
  - Discovered ATS Board URL (e.g. `https://jobs.ashbyhq.com/new-stealth-startup`).
  - Provider: `greenhouse`, `lever`, `ashby`, `workday`, `smartrecruiters`, `ripplehire`.
  - Discovered date & canonical hostname.
- **Generated Network Intelligence**:
  - Automatically feeds Node 0 (the central crawler) with unlisted and stealth startup career boards without manual curation.

### Stream 3: Real Market Requirements & Compensation Telemetry
- **Collected Data**:
  - Extracted compensation: `salary_min`, `salary_max`, `currency`.
  - Extracted requirements: `yoe_min`, `yoe_max`, `tech_stack: ["Go", "Kubernetes", "PostgreSQL"]`.
  - Dealbreaker flags: `clearance_required`, `visa_sponsorship`, `remote_policy`.
- **Generated Network Intelligence**:
  - Granular search filters: *"Show only roles requiring true 0–2 YOE with React/Go"*.

### Stream 4: Application Friction Index & Screening Question Bank
- **Collected Data**:
  - ATS portal category (1-click Ashby/Lever vs multi-page Workday/Taleo).
  - Screening question texts (*"Why do you want to work at X?"*, *"Sponsorship requirements"*).
- **Generated Network Intelligence**:
  - **Friction Badges**:
    - `🟢 Low Friction (Ashby/Lever — 2 mins, No Login Required)`
    - `🔴 High Friction (Workday — Account Required, 6 Essay Prompts)`
  - **Local Pre-Populator**: Enables the Chrome Extension to draft answers using the candidate's local AI before opening the form.

### Stream 5: Community Dead-Link & Scam Moderation
- **Collected Data**:
  - `job_fingerprint`
  - `report_reason`: `dead_link`, `already_closed`, `spam_or_scam`, `incorrect_metadata` (strictly required)
- **Moderation Threshold ($K \ge 3$)**:
  - When 3 distinct clients (an IPv4 address, or an IPv6 /64) report a listing, the job is hidden from search and the admins are alerted on Discord/Telegram. A person then restores it or marks it `status = 'expired'`; reports alone never expire a job.

---

## 3. The Chrome Extension AI Architecture (100% Free & Local)

The Chrome Extension is **100% free** and operates with complete user agency:

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│ CHROME EXTENSION: TWO-TIER AUTOFILL ARCHITECTURE                                │
├─────────────────────────────────────────────────────────────────────────────────┤
│                                                                                 │
│ 1. DETERMINISTIC MAPPING (Default — 100% Free, 0 AI Tokens Required)            │
│    • Personal Details (Name, Email, Phone, Address, Socials).                   │
│    • Education & Universities (Degree, Major, GPA, Grad Year).                  │
│    • Work History (Company, Title, Dates, Bullets).                             │
│    • Automatic PDF Resume file attachment.                                      │
│    • EEOC / Clearance / Sponsorship checkboxes.                                 │
│    • Instant autofill in 0.1 seconds across Workday, Taleo, Greenhouse.         │
│                                                                                 │
│ 2. OPTIONAL AI FIELD GENERATOR (Bring-Your-Own-Brain / Free Local LLM)          │
│    For custom screening questions ("Why Company X?", "Describe your Go exp"):   │
│    • Chrome Built-in AI (`window.ai` / Gemini Nano — 100% on-device, zero cost).│
│    • Free Google Gemini API Key (15 req/min free tier via Google AI Studio).    │
│    • Local Ollama (`http://localhost:11434` running Llama 3 / Mistral).         │
│    • OpenAI / Claude API Key (optional).                                        │
│                                                                                 │
│    User data and resumes NEVER touch central servers. Zero server bills.        │
└─────────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Public Zero-Auth Access Control & Anti-Scraping Defense

The API is **100% public with zero sign-in** (no user accounts, passwords, JWTs, or OAuth tokens). To protect the database from automated dumping while maintaining public access, the following defense-in-depth layers are active:

### Shield 1: Predefined Curated Diverse Feed (Edge Cached)
- Any visitor requesting `GET /v1/jobs` with no search filters receives the **exact same deterministic 100 jobs**.
- **Company Diversity Cap (Max 1 Job Per Company):** Analytical windowing (`PARTITION BY company ORDER BY posted_at DESC`) ensures no single enterprise (e.g. Capgemini) monopolizes the feed.
- **Edge Cache (`Cache-Control: public, max-age=300`):** the API marks this response cacheable, but Cloudflare only caches it once a Cache Rule is configured for `/v1/jobs` and `/v1/countries` (measured October 2026: `cf-cache-status: DYNAMIC`, i.e. not cached yet).

### Shield 2: The Search Depth Ceiling (500 Results Max)
- Any search query enforces a maximum depth: `offset + limit <= 500`.
- Any attempt to paginate deeper (`offset + limit > 500`) returns `HTTP 400 Bad Request: "Search depth limit reached (maximum 500 results). Please refine your filter criteria."`
- This slows bulk copying; it does not prevent it. A scraper can still walk the registry by varying filters, so the control that matters is the per-client request rate at the edge.

### Shield 3: Deep Search Across Full Metadata & Indian Tech Hubs
- The `q` parameter searches across:
  - `title`
  - `company`
  - `cleaned_description` / `raw_description` (full JD narrative)
  - `structured_metadata::text` (AI tech stack arrays, required skills, seniority)
- **Smart Location Expansion:** Filtering by India (`country_code=IN` or `location=India`) automatically matches Indian tech hubs (Bangalore, Bengaluru, Hyderabad, Pune, Gurgaon, Noida, Delhi, Mumbai, Chennai) as well as open global remote / location-unspecified roles.

### Shield 4: Staged Crowdsourcing Ingestion (`job_submissions` Isolation)
- `POST /v1/jobs` is open to community contributors and Chrome extension scouts.
- Submissions are staged in an isolated `job_submissions` table (`status = 'pending'`), protected by:
  - Whitelist of 34 approved ATS domains (`greenhouse.io`, `lever.co`, `ashbyhq.com`, etc.).
  - Deduplication via `job_fingerprint` (SHA-256 of the canonical URL; see `canonicalizeJobUrl` in `src/app.ts`).
  - Size caps: max 64 KB per description, max 16 KB structured metadata.
  - Spammers and bots **cannot write or overwrite the master active `jobs` table directly**.

### Shield 5: Sliding-Window IP Rate Limiting
- Enforced at reverse-proxy and Fastify Redis layers:
  - Default rate limit: 100 requests per 60 seconds per IP.
  - Mitigates dictionary/combinatorial keyword cycling.

---

## 5. Technical Action Plan for `career-agent-api`

### Phase 1: Database Schema Expansion (PostgreSQL)
- [x] Create `hiring_telemetry` table (anonymous status shifts: Applied $\rightarrow$ Interview/Reject).
- [x] Create `discovered_boards` table (crowdsourced ATS endpoints from extension scouts).
- [x] Create `company_intelligence` summary table (ghost scores, response velocity, friction category).
- [x] Create `job_submissions` staging table (isolates crowdsource submissions from master `jobs`).

### Phase 2: API Endpoints
- [x] `GET /v1/jobs`: Enforce 500-job search depth ceiling, diverse 1-job-per-company curated default feed, deep metadata search, and smart location expansion.
- [x] `POST /v1/jobs`: Public crowdsource ingestion into staging queue with ATS whitelist validation.
- [x] `POST /v1/boards/discover`: Ingest crowdsourced ATS endpoints from extension scouts.
- [x] `POST /v1/telemetry/funnel`: Submit anonymous stage transitions.
- [x] `GET /v1/intelligence/company/:slug`: Return aggregated response velocity and ghost scores.
- [x] `POST /v1/jobs/report`: Community dead-link reporting with 3-report auto-expiration and required reason.

### Phase 3: Extension & Desktop Client Integration
- [ ] Integrate deterministic Workday/Greenhouse autofill in Chrome Extension.
- [ ] Add optional Bring-Your-Own-Key / Chrome Built-in AI settings for essay questions.
- [ ] Wire passive ATS board discovery ping to `POST /v1/boards/discover`.
- [ ] Wire status update telemetry to `POST /v1/telemetry/funnel`.

