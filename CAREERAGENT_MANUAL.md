# CareerAgent — System Architecture & Workflow Manual

This document provides a high-level system overview, end-to-end workflow, architectural diagrams, and lifecycle tracking of CareerAgent.

---

## 1. High-Level Flow Chart

```mermaid
flowchart TD
    %% 1. Ingestion Sources
    subgraph S1["1. Sourcing & Discovery"]
        A1["ATS Crawlers<br/>(Greenhouse, Lever, Ashby, Workday)"] --> RAW["Raw Postings"]
        A2["Chrome Extension<br/>(1-click capture from LinkedIn/Indeed)"] --> RAW
        A3["Portals & Direct REST Endpoints"] --> RAW
    end

    %% 2. 5-Level Funnel
    subgraph S2["2. Automated 5-Level Funnel (Zero Token Cost)"]
        RAW --> L1{"Level 1: Target Title Match"}
        L1 -- Mismatch --> DISC["DISCARDED / IGNORED"]
        L1 -- Match --> L2{"Level 2: Dealbreakers<br/>(Location, YOE, Seniority)"}
        L2 -- Dealbreaker --> DISC
        L2 -- Passes --> L3{"Level 3: SimHash Dedup<br/>(Hamming Dist <= 5)"}
        L3 -- Duplicate --> DISC
        L3 -- Unique --> L4{"Level 4: Liveness Check<br/>(Active / Expired Status)"}
        L4 -- Expired --> DISC
        L4 -- Active --> INBOX["📥 INBOX (Fresh Qualified Roles)"]
    end

    %% 3. AI Scoring
    subgraph S3["3. AI Evaluation (Token-Gated)"]
        INBOX -->|Select & Evaluate| L5["🤖 Gemini AI Matcher<br/>(Fit Score, Skills, Gaps, Recommendations)"]
        L5 --> EVAL["⭐ EVALUATED<br/>(Score 0–100% + Reasoning)"]
    end

    %% 4. Tracking Pipeline
    subgraph S4["4. User Pipeline Stages (Board Columns)"]
        EVAL -->|Save / Track| SAVED["📌 ALL / SAVED (Tracked Pipeline)"]
        SAVED -->|Apply with Tailored Resume| APPLIED["📤 APPLIED"]
        APPLIED -->|Company Outreach| RESPONDED["💬 RESPONDED"]
        RESPONDED -->|Screening & Rounds| INTERVIEW["🎯 INTERVIEW"]
        INTERVIEW -->|Accepted| OFFER["🎉 OFFER / HIRED"]
        
        APPLIED -. Follow-up Cadence (3d) .-> FOLLOWUP["⏰ Follow-up Reminder"]
        INTERVIEW -. Outcome .-> REJECTED["❌ REJECTED"]
        INBOX -. Dismiss .-> SKIP["⏭️ SKIP / DISCARDED"]
    end

    classDef primary fill:#1e293b,stroke:#3b82f6,stroke-width:2px,color:#fff;
    classDef highlight fill:#064e3b,stroke:#10b981,stroke-width:2px,color:#fff;
    classDef discarded fill:#450a0a,stroke:#ef4444,stroke-width:1px,color:#fca5a5;
    class INBOX,EVAL,SAVED,APPLIED,RESPONDED,INTERVIEW,OFFER primary;
    class L5 highlight;
    class DISC,REJECTED,SKIP discarded;
```

---

## 2. End-to-End Workflow Stages

### Stage 1: Sourcing & Discovery
- **Universal ATS Engine**: Fetches job openings using zero-token HTTP API adapters (`backend/universal/providers/*.mjs`) for Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Oracle Cloud, etc.
- **Browser Fetcher**: Playwright fallback with persistent browser context for complex client-rendered JavaScript SPAs (e.g., TCS iBegin, Infosys, Tech Mahindra).
- **Chrome Extension** (`chrome-extension/`): One-click job capture from LinkedIn and Naukri with automatic DOM extraction, queued locally and batch-pushed to `/api/jobs/extension/batch`.

### Stage 2: 5-Level Automated Filtering (Free)
Before consuming LLM tokens, jobs pass through a multi-tier gate:
1. **Level 1 — Title Matching**: Fast keyword and regex checks against configured target roles (`include_terms`, `exclude_terms`).
2. **Level 2 — Dealbreakers**: Filters based on candidate preferences (remote vs. on-site, locations, minimum and maximum years of experience).
3. **Level 3 — SimHash Deduplication**: Computes 64-bit SimHash of cleaned job descriptions to detect cross-postings and duplicates (Hamming distance $\le 5$).
4. **Level 4 — Liveness & Status**: Detects expired, closed, or removed postings.
5. Roles passing Levels 1–4 are routed to the **`INBOX`** tab.

### Stage 3: Level 5 AI Evaluation (Gemini)
- Candidates select jobs to evaluate from `INBOX` or `ALL`.
- Gemini analyzes the full job description against candidate resume templates, domain background, and tech stack.
- Computes:
  - Overall match percentage (0–100%)
  - Score breakdown across Tech Stack, Experience, Domain, and Culture
  - Specific matching reasons and skill gaps
- Jobs are categorized into **`EVALUATED`**.

### Stage 4: Pipeline Stages & Tracking Columns
The pipeline provides 11 distinct tracking stages:

| Stage | Identifier | Description |
|---|---|---|
| **INBOX** | `NEW` | Fresh incoming roles that passed the 5-level pre-filter. |
| **ALL** | `ALL` | All active tracked pipeline jobs (excluding discarded/trash/skip). |
| **EVALUATED** | `EVALUATED` | Jobs evaluated and scored by AI. |
| **APPLIED** | `APPLIED` | Applications submitted by the candidate. |
| **RESPONDED** | `RESPONDED` | Company or recruiter reached out / replied. |
| **INTERVIEW** | `INTERVIEW` / `INTERVIEWING` | Technical rounds, HR screens, or onsite interviews. |
| **OFFER** | `OFFER` | Formal job offer received. |
| **HIRED** | `HIRED` | Offer accepted. |
| **REJECTED** | `REJECTED` | Application closed or rejected. |
| **DISCARDED** | `DISCARDED` / `IGNORED` / `TRASH` | Dealbreaker failures, duplicates, or removed roles. |
| **SKIP** | `SKIP` | Manually passed / skipped postings. |

### Stage 5: Follow-ups & Tailored Generation
- **Automated Follow-ups**: Evaluates cadence rules (e.g. 3-day follow-up after `APPLIED` or `RESPONDED`) to alert candidates to nudge recruiters.
- **Material Generation**: Creates tailored resumes, cover letters, and cold email outreach tailored specifically to each target job.

---

## 3. AI Providers & Sandboxing Architecture
CareerAgent supports multiple AI execution modes:
- **Cloud APIs**: Google Gemini API, Cerebras Cloud.
- **Zero-Config Local CLIs**: Antigravity (`agy`), Claude Code (`claude`), Copilot (`copilot`), etc. to leverage users' existing subscriptions without API keys.
- **Security & Sandboxing**: Because scraped job descriptions represent untrusted input, all local CLIs are protected via Bubblewrap (`bwrap`) OS-level filesystem namespaces and tool-stripping flags. See [docs/CLI_SECURITY_AND_SANDBOXING.md](docs/CLI_SECURITY_AND_SANDBOXING.md) for full details on the threat model, container security, and sandboxing architecture.

---

## 4. Crowdsourced Intelligence Network
CareerAgent includes a reciprocal, zero-PII crowdsourcing network where nodes share pre-extracted structured metadata (tech stack, YoE, remote policies) and liveness telemetry. This eliminates redundant ATS scraping and cuts AI token consumption by 85–90% via instant delta syncing. See [docs/CROWDSOURCE_NETWORK_ROADMAP.md](docs/CROWDSOURCE_NETWORK_ROADMAP.md) for the full architecture and roadmap.

