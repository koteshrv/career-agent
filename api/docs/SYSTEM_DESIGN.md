# CareerAgent API — System Design & Architecture Specification

> **The One-Stop Engineering Guide**: Architecture, Design Decisions, Schemas, Security Model, Trade-off Analysis, and Lifecycle Flows for `api.careeragent.fyi`.

> **Status (October 2026).** This document records the design intent. Where it differs from the code, the code and [README.md](../README.md) are right. Known differences:
> - **Client HMAC signatures** (sections 4C, 5, flow 1) are not implemented; requests are unsigned.
> - **Trust score and node quarantine** (section 4B, flow 4): the score is computed, but nothing rejects submissions from a quarantined node.
> - **Reports** hide a job and alert the admins; they no longer mark it `expired`.
> - **Search** is a Postgres full-text index (`jobs.search_tsv`) over title, company, AI summary, raw posting and metadata, not `ILIKE`. Free text is ranked, not required: `src/search/rank.ts` builds per-word title/skills/anywhere slots (with `synonyms.ts` aliases), SQL returns per-candidate bitmasks from one shared where-builder (`jobFilter` + `textCond`, so count and list agree), and the score (all words in title > title+skills > coverage > any, recency and a company-diversity penalty as tie-breaks) is computed in JS. A title hit must contain the word itself (stem-only hits such as `Development` for `developer` count as body hits). Common words read the newest title matches through the recency index and report `total_capped` from the planner estimate instead of counting every match. Saved-search alerts use the same where-builder. No job with every word gives `search.mode:'partial'` plus `suggestions`; a statement timeout falls back to a title-only retry (`search.partial:true`). `must_skills` is the only hard skill requirement. Page size 20, depth 500.
> - **Ingestion** (`POST /v1/jobs`) writes to `job_submissions`. Nothing in this repository promotes those rows into `jobs`, and batches are capped at 1,000.
> - **IP hashes** are HMAC-SHA256 keyed by `IP_SALT`, over the address (IPv4) or its /64 (IPv6).
> - **90-day archival** (section 8) is not implemented here. The connection pool default is 20.
> - **Edge caching**: the API sends `Cache-Control`, but a CDN only caches these responses if a cache rule is configured for them.

---

## Table of Contents
1. [Executive Summary & System Vision](#1-executive-summary--system-vision)
2. [Target Personas & Ecosystem Architecture](#2-target-personas--ecosystem-architecture)
3. [Architectural Evolution & Key Learnings](#3-architectural-evolution--key-learnings)
4. [Trade-Off Analysis & Compared Options](#4-trade-off-analysis--compared-options)
   - [A. Auth & Economic Models: JWT / SSO vs. 100% Public Data Network](#a-auth--economic-models-jwt--sso-vs-100-public-data-network)
   - [B. Malicious Uploader Detection: ML / RL vs. Mathematical Trust Score](#b-malicious-uploader-detection-ml--rl-vs-mathematical-trust-score)
   - [C. Client Verification in Open Source: Hiding Secrets vs. Data-Level Fortress](#c-client-verification-in-open-source-hiding-secrets-vs-data-level-fortress)
   - [D. Privacy & GDPR: Raw IP Storage vs. Salted Cryptographic Hashing](#d-privacy--gdpr-raw-ip-storage-vs-salted-cryptographic-hashing)
5. [The Three-Tier Security Fortress](#5-the-three-tier-security-fortress)
6. [Complete Database Schema & Data Models](#6-complete-database-schema--data-models)
7. [End-to-End System Flows (Mermaid Diagrams)](#7-end-to-end-system-flows)
   - [Flow 1: Universal Batch Ingestion (`POST /v1/jobs`)](#flow-1-universal-batch-ingestion-post-v1jobs)
   - [Flow 2: Fast Bulk Fingerprint Check (`POST /v1/jobs/check`)](#flow-2-fast-bulk-fingerprint-check-post-v1jobscheck)
   - [Flow 3: Search & Candidate Feed (`GET /v1/jobs`)](#flow-3-search--candidate-feed-get-v1jobs)
   - [Flow 4: Community Moderation & Auto-Quarantine (`POST /v1/jobs/report`)](#flow-4-community-moderation--auto-quarantine-post-v1jobsreport)
   - [Flow 5: Node Health & Scraper Telemetry (`POST /v1/telemetry/heartbeat`)](#flow-5-node-health--scraper-telemetry-post-v1telemetryheartbeat)
8. [Hardware Safeguards & Retention Policy (Raspberry Pi 5)](#8-hardware-safeguards--retention-policy-raspberry-pi-5)

---

## 1. Executive Summary & System Vision

`career-agent-api` is the high-throughput, crowdsourced job intelligence backbone for the CareerAgent ecosystem. Running on self-hosted lightweight hardware (Raspberry Pi 5 fronted by Cloudflare), it ingests, canonicalizes, deduplicates, and serves live job postings reverse-engineered directly from upstream Applicant Tracking Systems (ATS) such as Greenhouse, Lever, Workday, Ashby, SmartRecruiters, and enterprise career portals.

### The Core Shift: Processed Intelligence Over Raw URLs
Scraping raw DOM HTML is fragile and unscalable. Today, distributed client nodes directly interface with upstream ATS network endpoints. The central API acts as:
1. **The Canonical Registry**: Deterministic SHA-256 fingerprinting prevents re-scraping millions of duplicate postings across nodes.
2. **The LLM Cache**: Storing pre-extracted structured metadata (YOE, tech stack, salary, remote policy) saves massive token spend across the network.
3. **The Liveness Sentinel**: Multi-node consensus tracking and community reporting withdraw closed and ghost jobs within minutes.

---

## 2. Target Personas & Ecosystem Architecture

A major architectural insight was clearly segmenting our two core user types:

```
                                  ┌─────────────────────────────────────────────────────────────┐
                                  │                     Cloudflare Edge WAF                     │
                                  │         Rate Limiting: 20 req / 10s per IP (Unmetered)      │
                                  └──────────────────────────────┬──────────────────────────────┘
                                                                 │ HTTPS
                                                                 ▼
                                  ┌─────────────────────────────────────────────────────────────┐
                                  │                  CareerAgent Central API                    │
                                  │                    api.careeragent.fyi                      │
                                  │              (Fastify + PostgreSQL 16 + Redis)              │
                                  └───────────────▲─────────────────────────────▲───────────────┘
                                                  │                             │
                     Authenticated via HMAC / Sync│                             │ Public Read-Only Search
                     Batch Pushes & Fingerprint Check                             Max 20 jobs / request
                                                  │                             │
                   ┌──────────────────────────────┴──────────────┐ ┌────────────┴──────────────────────────────┐
                   │               PERSONA A:                    │ │               PERSONA B:                  │
                   │        Power Users / Scraper Nodes          │ │        General Candidates / Seekers       │
                   │         (Runs Docker / CLI Local)           │ │         (Zero Technical Setup)            │
                   ├─────────────────────────────────────────────┤ ├───────────────────────────────────────────┤
                   │ • Runs career-agent locally on localhost    │ │ • Visits jobs.careeragent.fyi (Web Portal)│
                   │ • Headless background daemon via Cron       │ │ • Installs Chrome Extension for 1-click   │
                   │ • Scrapes ATS endpoints directly            │ │   application form autofilling            │
                   │ • Pushes jobs (up to 5,000 per request)     │ │ • Never uses Docker, CLI, or terminal     │
                   │ • Queries fingerprints via /v1/jobs/check   │ │ • Reads from central API without login    │
                   │ • Never visits the public jobs portal       │ │ • Personal resume stored in browser local │
                   └─────────────────────────────────────────────┘ └───────────────────────────────────────────┘
```

---

## 3. Architectural Evolution & Key Learnings

```
   Phase 1: Authenticated "Give-to-Get"          Phase 2: Unauthenticated Open Sync         Phase 3: Production Canonical Registry
 ┌──────────────────────────────────────┐     ┌────────────────────────────────────┐     ┌───────────────────────────────────────┐
 │ • JWT Tokens & Google/GitHub SSO     │     │ • Auth completely removed          │     │ • Canonical SHA-256 Fingerprinting    │
 │ • Credit deduction per pull          │ ──► │ • Free push & pull                 │ ──► │ • Upstream ATS Provenance & Consensus │
 │ • Daily quotas & strike-bans         │     │ • Strict ATS Domain Whitelist      │     │ • Privacy-preserving Salted IP Hashes │
 │ • High user friction; fragile DOM    │     │ • Direct ATS API scraping          │     │ • Client Telemetry & Trust Scoring    │
 └──────────────────────────────────────┘     └────────────────────────────────────┘     └───────────────────────────────────────┘
```

### Key Learnings:
1. **The Economy Became an Obstacle**: When scrapers reverse-engineered ATS APIs directly (e.g. pulling 1,000 jobs in 2 seconds), awarding 1 credit per job made the "Give-to-Get" credit economy meaningless. Removing user accounts eliminated 1,400+ lines of JWT/SSO middleware and unlocked high-velocity node sync.
2. **Client Hardware Constraints**: Running on a Raspberry Pi 5 with NVMe/microSD means unbounded text dumps (`raw_description`) or arbitrary JSON structures will crash PostgreSQL via disk saturation and OOM errors. Strict size boundaries (64KB JD, 16KB JSONB) are non-negotiable.
3. **Open-Source Client Dilemma**: In an open-source project, you can never rely on hidden secrets or embedded client tokens. Data validation rules and computational checks must enforce integrity.

---

## 4. Trade-Off Analysis & Compared Options

### A. Auth & Economic Models: JWT / SSO vs. 100% Public Data Network

| Dimension | Option A: JWT / OAuth2 / SSO | Option B: 100% Public (Our Decision) | Why We Chose Option B |
| :--- | :--- | :--- | :--- |
| **User Friction** | Extreme (Login required to browse/search) | Zero (Instant search on web & extension) | Public job boards need top-of-funnel viral growth. Login prompts drop conversion by 80%. |
| **Node Automation** | High complexity (OAuth token refreshes) | Simple HTTP requests from Docker | Scraper daemons run reliably 24/7 without token expiration failures. |
| **Server Overhead** | High (User tables, session state, JWT verify) | Ultra-low (Stateless, sub-millisecond routing) | Fits within the low-memory footprint of Raspberry Pi 5. |
| **Data Liability** | High (Storing user emails, profiles, PII) | Zero PII stored anywhere | Full GDPR/CCPA immunity. |

---

### B. Malicious Uploader Detection: ML / RL vs. Mathematical Trust Score

We evaluated whether a Machine Learning (ML) or Reinforcement Learning (RL) model should be trained to detect and flag malicious uploaders.

| Evaluation Metric | Semi-Supervised ML / RL | Mathematical Heuristic (Our Decision) |
| :--- | :--- | :--- |
| **Hardware Suitability** | Poor: PyTorch/ONNX inference adds 50–200ms latency and 500MB+ RAM on Pi 5. | Excellent: O(1) mathematical ratio calculated in SQL in $< 1\text{ms}$. |
| **Training Data Requirement** | High: Requires tens of thousands of labeled "malicious" vs "legitimate" scraping payloads. | Zero: Operates purely on actual community report ratios. |
| **Explainability** | Black box: Difficult to debug false positives or explain bans to open-source contributors. | 100% transparent: Direct mathematical formula based on verified bad links. |
| **Verdict** | **Rejected** (Premature over-engineering) | **Adopted**: $\text{Trust} = \frac{\text{Accepted}}{\text{Accepted} + 5 \times \text{Reports}}$ |

---

### C. Client Verification in Open Source: Hiding Secrets vs. Data-Level Fortress

| Approach | How It Works | Vulnerability in Open Source | Decision |
| :--- | :--- | :--- | :--- |
| **Hardcoded Secret** | Client sends hardcoded API key in header | Anyone reading GitHub copies the key in 5 seconds. | **Rejected** (Security through obscurity). |
| **Proof-of-Work (Hashcash)** | Client solves CPU hash puzzle before push | Excellent (requires 0 secrets), but adds 50ms latency and CPU burn on low-power devices. | **Held for Phase 2** if distributed botnets emerge. |
| **HMAC with Replay Timestamp + Edge WAF** | Client signs payload + timestamp; Cloudflare rate limits volume | Even if key is copied, replay attacks fail after 60s, and Cloudflare drops 50k floods before reaching Pi. | **Adopted**: Rejects 99.9% of random scanners and bots without database queries. |

---

### D. Privacy & GDPR: Raw IP Storage vs. Salted Cryptographic Hashing

Under GDPR and CCPA, raw IP addresses are Personally Identifiable Information (PII).
* **The Vulnerability**: Storing raw IPs in a public or open database exposes user residential locations and invites legal liability.
* **The Solution**: Salted one-way hashing:
  $$\text{uploader\_ip\_hash} = \text{SHA256}(\text{Client IP} + \text{SERVER\_SALT})$$
* **Result**: Enables distinct contributor counts and abuse bans without storing a single byte of plain-text PII.

---

## 5. The Three-Tier Security Fortress

```
                                  Incoming Request (e.g. 50,000 requests/sec attack)
                                                          │
                                                          ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ TIER 1: CLOUDFLARE GLOBAL EDGE WAF                                                                              │
│ • Volumetric Shield: Free-tier unmetered rate limiting drops bursts > 20 req / 10s per IP with HTTP 429.        │
│ • Zero CPU/Bandwidth Impact: Dropped at Cloudflare edge data centers; 0 bytes reach the Raspberry Pi.           │
└─────────────────────────────────────────────────────────┬───────────────────────────────────────────────────────┘
                                                          │ Passes Edge (Legitimate Traffic)
                                                          ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ TIER 2: FASTIFY APPLICATION SHIELD (0.05ms Reject)                                                              │
│ • HMAC Replay Protection: Rejects expired timestamps (|now - ts| > 60s) and bad signatures before DB query.     │
│ • Null-Byte Sanitizer: Strips '\0' to prevent PostgreSQL C-string buffer crashes.                              │
│ • Payload Bounds Gate:                                                                                          │
│   - Max Batch Size: 5,000 jobs per request                                                                      │
│   - Max JD Size: 64 KB per job description                                                                      │
│   - Max Metadata Size: 16 KB per JSONB payload                                                                  │
│   - Max String Lengths: 512 chars (title, company, location) / 2048 chars (url)                                 │
└─────────────────────────────────────────────────────────┬───────────────────────────────────────────────────────┘
                                                          │ Validated Payload Structure
                                                          ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ TIER 3: POSTGRESQL PROTOCOL & DOMAIN LEVEL DEFENSE                                                              │
│ • ATS Domain Whitelist: Dynamic lookup against allowed_domains (34+ approved ATS systems).                     │
│ • Protocol Parameterization: Native PQexecParams ($1, $2, ...) prevents all SQL injection.                      │
│ • ILIKE Wildcard Sanitization: Escapes %, _, \ to prevent search-query ReDoS table exhaustion.                  │
│ • Safe Upsert Fusion: Merges missing metadata without ever overwriting established fields with NULL.            │
└─────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 6. Complete Database Schema & Data Models

```
┌──────────────────────────────────────┐       1 : N       ┌────────────────────────────────────────────────────────┐
│             client_nodes             │ ◄──────────────── │                          jobs                          │
├──────────────────────────────────────┤ (uploader_node_id)├────────────────────────────────────────────────────────┤
│ node_id (UUID, PK)                   │                   │ id (UUID, PK)                                          │
│ app_type (VARCHAR(16))               │                   │ job_fingerprint (VARCHAR(64), UNIQUE) ── [SimHash/SHA] │
│ app_version (VARCHAR(32))            │                   │ company (TEXT)                                         │
│ os (VARCHAR(16))                     │                   │ title (TEXT)                                           │
│ arch (VARCHAR(16))                   │                   │ location (TEXT)                                        │
│ python_version (VARCHAR(16))         │                   │ url (TEXT)                                             │
│ country_code (VARCHAR(2))            │                   │ apply_url (TEXT)                                       │
│ ip_hash (VARCHAR(64))                │                   │ ats_provider (VARCHAR(32))                             │
│ total_jobs_pushed (INT)              │                   │ external_job_id (TEXT)                                 │
│ total_jobs_pulled (INT)              │                   │ workplace_type (VARCHAR(16))                           │
│ trust_score (NUMERIC(4,3))           │                   │ country_code (VARCHAR(2))                              │
│ is_quarantined (BOOLEAN)             │                   │ employment_type (VARCHAR(16))                          │
│ last_seen_at (TIMESTAMPTZ)           │                   │ status (VARCHAR(16)) ── ['active'|'expired']           │
│ created_at (TIMESTAMPTZ)             │                   │ raw_description (TEXT <= 64KB)                         │
└──────────────────────────────────────┘                   │ content_hash (VARCHAR(64))                             │
                                                           │ structured_metadata (JSONB <= 16KB)                    │
┌──────────────────────────────────────┐       N : 1       │ verification_count (INT) ── [Consensus Counter]        │
│             job_reports              │ ────────────────► │ posted_at (TIMESTAMPTZ)                                │
├──────────────────────────────────────┤     (job_id)      │ last_verified_at (TIMESTAMPTZ)                         │
│ job_id (UUID, FK)                    │                   │ created_at (TIMESTAMPTZ)                               │
│ reporter_ip_hash (VARCHAR(64))       │                   │ uploader_node_id (UUID, FK)                            │
│ reason (VARCHAR(32))                 │                   │ uploader_ip_hash (VARCHAR(64))                         │
│ details (TEXT)                       │                   │ is_flagged (BOOLEAN)                                   │
│ created_at (TIMESTAMPTZ)             │                   └────────────────────────────────────────────────────────┘
│ PK: (job_id, reporter_ip_hash)       │
└──────────────────────────────────────┘
```

### PostgreSQL DDL Definition

```sql
-- PostgreSQL 16 Production Schema for CareerAgent API

-- 1. Allowed ATS Domains (Whitelist)
CREATE TABLE allowed_domains (
    domain TEXT PRIMARY KEY,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 2. Telemetry & Reputation Registry for Scraping Nodes
CREATE TABLE client_nodes (
    node_id UUID PRIMARY KEY,
    app_type VARCHAR(16) NOT NULL,                    -- 'docker', 'cli', 'desktop', 'chrome_extension'
    app_version VARCHAR(32) NOT NULL,                 -- e.g. '1.4.2'
    os VARCHAR(16),                                   -- 'linux', 'darwin', 'windows'
    arch VARCHAR(16),                                 -- 'x86_64', 'aarch64'
    python_version VARCHAR(16),
    country_code VARCHAR(2),                          -- Inferred from CF-IPCountry
    ip_hash VARCHAR(64) NOT NULL,
    total_jobs_pushed INT DEFAULT 0,
    total_jobs_pulled INT DEFAULT 0,
    trust_score NUMERIC(4, 3) DEFAULT 1.000,          -- 0.000 to 1.000
    is_quarantined BOOLEAN DEFAULT FALSE,
    last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_client_nodes_last_seen ON client_nodes(last_seen_at DESC);
CREATE INDEX idx_client_nodes_ip_hash ON client_nodes(ip_hash);

-- 3. Core Canonical Jobs Table
CREATE TABLE jobs (
    id UUID PRIMARY KEY,
    job_fingerprint VARCHAR(64) UNIQUE NOT NULL,      -- SHA256(canonical_url); rule in src/app.ts canonicalizeJobUrl
    company TEXT NOT NULL,
    title TEXT NOT NULL,
    location TEXT,
    url TEXT NOT NULL,
    apply_url TEXT,                                   -- Direct apply form deep-link
    ats_provider VARCHAR(32),                         -- 'greenhouse', 'workday', 'lever', etc.
    external_job_id TEXT,                             -- ATS Requisition ID
    workplace_type VARCHAR(16) DEFAULT 'onsite',      -- 'remote', 'hybrid', 'onsite'
    country_code VARCHAR(2),                          -- ISO 3166-1 alpha-2
    employment_type VARCHAR(16) DEFAULT 'full_time',  -- 'full_time', 'contract', 'internship'
    status VARCHAR(16) DEFAULT 'active',              -- 'active', 'expired', 'archived'
    raw_description TEXT,                             -- Markdown/Plaintext (<= 64KB)
    content_hash VARCHAR(64),                         -- SHA256(raw_description)
    structured_metadata JSONB NOT NULL DEFAULT '{}'::jsonb, -- Validated AI attributes (<= 16KB)
    verification_count INT DEFAULT 1,                 -- Consensus counter
    posted_at TIMESTAMP WITH TIME ZONE,               -- Upstream publication date
    last_verified_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    uploader_node_id UUID REFERENCES client_nodes(node_id) ON DELETE SET NULL,
    uploader_ip_hash VARCHAR(64),                     -- Salted SHA256(IP + salt)
    is_flagged BOOLEAN DEFAULT FALSE
);

CREATE INDEX idx_jobs_fingerprint ON jobs(job_fingerprint);
CREATE INDEX idx_jobs_created_at ON jobs(created_at DESC);
CREATE INDEX idx_jobs_provider ON jobs(ats_provider);
CREATE INDEX idx_jobs_workplace_country ON jobs(workplace_type, country_code);
CREATE INDEX idx_jobs_status_active ON jobs(status) WHERE status = 'active' AND is_flagged = FALSE;

-- 4. Community Reporting & Moderation
CREATE TABLE job_reports (
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    reporter_ip_hash VARCHAR(64) NOT NULL,
    reason VARCHAR(32) NOT NULL,                      -- 'dead_link', 'already_closed', 'spam_or_scam', 'incorrect_metadata'
    details TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (job_id, reporter_ip_hash)
);

CREATE INDEX idx_job_reports_job ON job_reports(job_id);
```

---

## 7. End-to-End System Flows

### Flow 1: Universal Batch Ingestion (`POST /v1/jobs`)

```mermaid
sequenceDiagram
    autonumber
    participant Node as Scraper Node (Docker)
    participant Edge as Cloudflare Edge
    participant API as Fastify API
    participant DB as PostgreSQL 16

    Node->>Edge: POST /v1/jobs (HMAC signature, timestamp, batch <= 5000)
    alt Request flood (> 20 req / 10s)
        Edge-->>Node: 429 Too Many Requests (Blocked at Edge)
    end
    Edge->>API: Forward legitimate request
    Note over API: 1. Verify HMAC signature & |now - ts| <= 60s<br/>2. Strip null bytes (\0)<br/>3. Cap JD <= 64KB, Metadata <= 16KB<br/>4. Validate ATS URLs against allowed_domains
    alt Signature invalid or timestamp expired
        API-->>Node: 401 Unauthorized
    else All URLs rejected by whitelist
        API-->>Node: 400 Bad Request
    end
    API->>DB: Upsert client_nodes (touch last_seen_at, increment total_pushed)
    API->>DB: Batch Upsert Jobs ON CONFLICT (job_fingerprint)
    Note over DB: • verification_count = jobs.verification_count + 1<br/>• last_verified_at = CURRENT_TIMESTAMP<br/>• structured_metadata = COALESCE merge<br/>• raw_description = COALESCE(existing, new)
    DB-->>API: Row count & changes metadata
    API-->>Node: 200 OK { success: true, jobs_accepted: N, invalid_skipped: M }
```

---

### Flow 2: Fast Bulk Fingerprint Check (`POST /v1/jobs/check`)

Allows scraping nodes to ask: *"Which of these 500 jobs does the network already have?"* in a single round-trip before executing expensive LLM parsing.

```mermaid
sequenceDiagram
    autonumber
    participant Node as Scraper Node
    participant API as Fastify API
    participant DB as PostgreSQL 16

    Node->>API: POST /v1/jobs/check { fingerprints: [fp1, fp2, fp3, ...] }
    Note over API: Validate array length (1 <= length <= 1,000)
    API->>DB: SELECT id, company, title, url, job_fingerprint, structured_metadata<br/>FROM jobs WHERE job_fingerprint = ANY($1) AND status = 'active'
    DB-->>API: Return matching records
    Note over API: Partition input array into:<br/>• indexed: { fp1: {...}, fp2: {...} }<br/>• missing_fingerprints: [fp3]
    API-->>Node: 200 OK { success: true, indexed, missing_fingerprints }
```

---

### Flow 3: Search & Candidate Feed (`GET /v1/jobs`)

```mermaid
sequenceDiagram
    autonumber
    participant Client as Candidate (Portal / Extension)
    participant API as Fastify API
    participant DB as PostgreSQL 16

    Client->>API: GET /v1/jobs?q=engineer&workplace_type=remote&country_code=US&limit=20
    Note over API: 1. Sanitize search query: escapeLike(q)<br/>2. Cap limit: Math.min(Math.max(limit, 1), 20)<br/>3. Compute hash of client IP
    API->>DB: SELECT * FROM jobs<br/>WHERE status = 'active' AND is_flagged = FALSE<br/>AND (title ILIKE $1 OR company ILIKE $1)<br/>AND workplace_type = $2 AND country_code = $3<br/>ORDER BY created_at DESC LIMIT 21 OFFSET $4
    DB-->>API: Matching rows
    Note over API: Evaluate has_more (rows.length > 20)<br/>Slice exactly 20 jobs
    API-->>Client: 200 OK { success: true, jobs: [...], limit: 20, has_more: true }
```

---

### Flow 4: Community Moderation & Auto-Quarantine (`POST /v1/jobs/report`)

```mermaid
sequenceDiagram
    autonumber
    participant Candidate as Candidate / Extension
    participant API as Fastify API
    participant DB as PostgreSQL 16

    Candidate->>API: POST /v1/jobs/report { job_id, reason: 'dead_link' }
    Note over API: 1. Validate UUID format<br/>2. Hash reporter IP: SHA256(IP + salt)<br/>3. Verify reason in enum
    API->>DB: INSERT INTO job_reports (job_id, reporter_ip_hash, reason)<br/>ON CONFLICT DO NOTHING
    alt Already reported by this IP
        API-->>Candidate: 200 OK { success: true, message: 'Already reported' }
    end
    API->>DB: SELECT COUNT(DISTINCT reporter_ip_hash) FROM job_reports WHERE job_id = $1
    DB-->>API: Distinct count = 3
    opt Count >= 3 reports
        API->>DB: UPDATE jobs SET is_flagged = TRUE WHERE id = $1
        Note over DB: Job instantly hidden from feeds & search
        API->>DB: Calculate Uploader Trust Score:<br/>Trust = Accepted / (Accepted + 5 * Reports)
        opt Trust Score < 0.700
            API->>DB: UPDATE client_nodes SET is_quarantined = TRUE WHERE node_id = $uploader
            Note over API: Uploader node quarantined; future pushes auto-rejected
        end
    end
    API-->>Candidate: 200 OK { success: true, job_flagged: true }
```

---

### Flow 5: Node Health & Scraper Telemetry (`POST /v1/telemetry/heartbeat`)

```mermaid
sequenceDiagram
    autonumber
    participant Docker as Docker Daemon
    participant API as Fastify API
    participant DB as PostgreSQL 16

    Docker->>API: POST /v1/telemetry/heartbeat<br/>{ node_id, app_version: "1.4.2", scrape_stats: { greenhouse_ok: 120, workday_err: 0 } }
    Note over API: Ingest operational metrics without jobs payload
    API->>DB: UPDATE client_nodes SET<br/>last_seen_at = NOW(), app_version = $2<br/>WHERE node_id = $1
    API-->>Docker: 200 OK { status: 'healthy', acknowledged: true }
```

---

## 8. Hardware Safeguards & Retention Policy (Raspberry Pi 5)

To guarantee that a self-hosted Raspberry Pi 5 runs smoothly for years without database degradation or disk exhaustion:

1. **Payload Strict Upper Bounds**:
   - `raw_description`: $\le 64\text{ KB}$ per posting.
   - `structured_metadata`: $\le 16\text{ KB}$ per posting.
   - Batch size: $\le 5,000$ jobs per HTTP request.
2. **Automated 90-Day Retention / Pruning**:
   - Postings where `last_verified_at < NOW() - INTERVAL '90 days'` transition automatically to `status = 'archived'`.
   - `GET /v1/jobs` index filters on `WHERE status = 'active'`, keeping search queries sub-10ms even as the historical archive grows to hundreds of thousands of rows.
3. **Hardcoded Maximum Pull Cap**:
   - `limit` is strictly clamped to `Math.min(limit, 20)`. No client can pull 10,000 jobs in one request to memory-exhaust the Pi's Node.js event loop.
4. **Connection Pool Bounds**:
   - PostgreSQL connection pool configured to `max: 10` connections with a strict `statement_timeout: 10_000` (10 seconds) to prevent any hung query from starving server threads.

---

### Document Approvals & Next Steps
- **Branch**: `feature/crowdsource-canonical-registry`
- **Implementation Order**:
  1. `schema.sql` & `migrations/0006_canonical_registry_and_telemetry.sql`
  2. Security sanitizers (`escapeLike`, `sanitizeText`, `hashClientIp`, HMAC verification)
  3. API routes (`POST /v1/jobs`, `POST /v1/jobs/check`, `POST /v1/telemetry/heartbeat`, `POST /v1/jobs/report`, `GET /v1/jobs`)
  4. Contract synchronization (`openapi.yaml`, `postman/postman_collection.json`)
  5. Vitest automated test suite verification.

