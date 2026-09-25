# CareerAgent Crowdsourced Network: Architecture & Technical Roadmap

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
  - `report_reason`: `dead_link_404`, `staffing_scam`, `closed_portal`, `duplicate`
- **Moderation Threshold ($K \ge 2$)**:
  - When 2 independent nodes report a listing dead or 404, the job is globally marked `EXPIRED`.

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

## 4. Access Control & Anti-Database Scraping Defense

While the platform is 100% free for humans, the **38,000+ job database must be protected from automated bulk dumping and cloning**:

### Shield 1: The Hard Search Depth Ceiling (`offset <= 100`)
- Any search query on `GET /v1/jobs` enforces a hard depth cap: `offset + limit <= 100`.
- Attempts to paginate deeper (`offset > 100`) gracefully return `{"jobs": [], "has_more": false}`.
- Real candidates never read past 100 results per query. Automated scrapers cannot loop through the 38,000 jobs.

### Shield 2: Cloudflare DataCenter ASN Blocking
- Cloudflare WAF blocks/challenges automated requests originating from data-center ASNs (AWS, DigitalOcean, Hetzner, GCP).
- Real job seekers search from residential broadband and mobile networks.

### Shield 3: Search Payload Stripping
- Public search results return metadata, titles, companies, YOE, skills, and the direct ATS link.
- The **10,000-character raw JD description is stripped** from bulk search lists.
- Candidates click the direct ATS link to read or apply on the company's real portal.

### Shield 4: Rate Limiting
- Enforced at Cloudflare and FastAPI layers:
  - Max **60 requests per minute** per IP.
  - Max **300 requests per day** per IP.

### Shield 5: Node 0 Ingestion Lockdown
- `POST /v1/jobs` (Ingestion endpoint) is locked down exclusively to authenticated Node 0 bearer secret.
- Public users cannot poison or overwrite the master database.

---

## 5. Technical Action Plan for `career-agent-api`

### Phase 1: Database Schema Expansion (PostgreSQL)
- [ ] Create `hiring_telemetry` table (anonymous status shifts: Applied $\rightarrow$ Interview/Reject).
- [ ] Create `discovered_boards` table (crowdsourced ATS endpoints from extension scouts).
- [ ] Create `company_intelligence` summary view (ghost scores, response velocity).

### Phase 2: API Endpoints
- [ ] `GET /v1/jobs`: Enforce 100-job search depth ceiling and strip raw descriptions from list output.
- [ ] `POST /v1/jobs/discover`: Ingest crowdsourced URLs from extension scouts and queue for Node 0 verification.
- [ ] `POST /v1/telemetry/funnel`: Submit anonymous stage transitions.
- [ ] `GET /v1/intelligence/company/:slug`: Return aggregated response velocity and ghost scores.
- [ ] `POST /v1/jobs/report`: Community dead-link reporting with 2-report auto-expiration.

### Phase 3: Extension & Desktop Client Integration
- [ ] Integrate deterministic Workday/Greenhouse autofill in Chrome Extension.
- [ ] Add optional Bring-Your-Own-Key / Chrome Built-in AI settings for essay questions.
- [ ] Wire passive ATS board discovery ping to `POST /v1/jobs/discover`.
