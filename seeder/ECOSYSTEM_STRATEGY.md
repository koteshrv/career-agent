# CareerAgent Ecosystem: Architecture, Strategy & Monetization Blueprint

**Document Version:** 2.0  
**Updated:** September 2026  
**Scope:** Architectural blueprint, Open-Source vs. SaaS mechanics, Passive Crowdsourcing, Extension Discovery, and Candidate Monetization.

---

## 1. Executive Summary & Core Paradigm

The CareerAgent ecosystem is built on a clear separation of concerns:
- **Code is Open (The Distribution Engine):** `career-agent` desktop client and its ATS provider catalog (`sources/providers/`) are open source. Developers can inspect, self-host, and contribute adapters for any company career portal on earth.
- **Data & 24/7 Operations are the Moat (The Commercial Product):** `career-agent-seeder` (User 0) runs continuously behind WireGuard VPN tunnels, crawling 127+ (expanding to 500+) enterprise and tech boards, enriching JDs via dual Gemini Flash-Lite slot pools at zero compute cost, and serving real-time alerts.
- **Passive Crowdsourcing is the Scaler (The Extension Engine):** Real users applying to jobs via the Chrome Extension passively discover and report new job URLs and obscure company portals to the central brain—bypassing Cloudflare/bot blocks effortlessly without synthetic scraping swarms.

---

## 2. The 4-Repository Ecosystem Architecture

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│ 1. career-agent-seeder (PRIVATE - Node 0 Core Pipeline)                         │
│ • Runs 24/7 on Pi 5 + i5 host behind ProtonVPN WireGuard tunnels.               │
│ • Scheduled deep crawl across 127+ known company boards.                        │
│ • Two-Tier Fetcher: Fast HTTP (<150ms) + Persistent Playwright Chromium Daemon. │
│ • Dual Flash-Lite SlotPool (3.5fl + 3.1fl) enriches 15-job batches for $0.00.   │
│ • Pushes verified, deduplicated jobs to Central API.                            │
└────────────────────────────────────────┬────────────────────────────────────────┘
                                         │ HTTPS Ingestion (Node 0 Auth)
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ 2. career-agent-api (PRIVATE - Central Intelligence Backend)                    │
│ • Domain: api.careeragent.fyi (FastAPI + PostgreSQL / SQLite Cache).            │
│ • Core Capabilities:                                                            │
│   - POST /v1/jobs/check (Bulk SHA-256 fingerprint deduplication).               │
│   - POST /v1/jobs (Ingestion endpoint - restricted to Node 0).                  │
│   - POST /v1/jobs/discover (Passive crowdsourcing endpoint from extension).     │
│   - GET  /v1/jobs (Search filtered by true yoe_min, tech_stack, salary).        │
│   - GET  /v1/alerts (Sub-10-minute real-time webhook & Telegram stream).        │
└───────────────────────┬─────────────────────────────────┬───────────────────────┘
                        │                                 │
                        ▼                                 ▼
┌───────────────────────────────────────┐ ┌───────────────────────────────────────┐
│ 3. career-agent (OPEN SOURCE)         │ │ 4. career-agent-web (app.careeragent) │
│ • Target: Engineers, homelab, OSS.    │ │ • Target: 85% Non-Tech Job Seekers    │
│ • Desktop App (FastAPI + React).      │   (PMs, Designers, Ops, Finance).       │
│ • Chrome Extension (Local Autofill).  │ │ • Zero-install Web SaaS with Google   │
│ • Provider Catalog (sources/):        │   OAuth.                                │
│   - Users can pull from providers.    │ │ • Live access to 15,000+ un-ghosted   │
│   - Community submits PRs for new ATS │   jobs without running any scripts.     │
│     adapters (India IT, GCCs, EU).    │ │ • Paid Tier ($5–$9/mo): Instant       │
│ • Local SQLite Vault: 100% private.   │   alerts, Workday autofill, JD archive. │
└───────────────────────────────────────┘ └───────────────────────────────────────┘
```

---

## 3. The Provider Catalog & Open Source Flywheel

### Why `career-agent` Includes the Provider Adapters
In `career-agent`, the `sources/providers/` directory is open source. 
- Any engineer can clone the tool and run job pulls directly against supported ATS providers on their own machine.
- When an engineer wants to track a company not currently supported (e.g. a specific Indian IT firm, an airline, or a regional GCC), **they write an adapter for that company and submit a Pull Request**.
- Once merged, every user of `career-agent` can pull from that provider.

### The Symbiosis Between OSS Contributors and Node 0
- **The Hardest Problem in Web Scraping is Maintenance:** Company career portals frequently update DOM selectors, URL schemas, and ATS vendors. A single solo developer cannot manually maintain 500 individual scrapers.
- **The Community Solves Breadth:** The open-source community fixes broken selectors and adds new company adapters because they want those jobs on their local clients.
- **Node 0 Solves Operations:** You take the community-maintained provider catalog and run it continuously 24/7 on your dedicated Pi 5 + i5 hardware behind VPNs. You handle the server costs, IP management, and AI extraction that individual users cannot maintain.
- **Contributor Reward:** Anyone whose provider PR is merged receives **3 to 6 months of free Pro API access** to the central cloud platform.

---

## 4. Passive Crowdsourcing: The Extension Discovery Engine (The Waze / Simplify Model)

Rather than asking users to run complex, heavy background scraping daemons (which trigger bot detection, consume laptop batteries, and risk Sybil data fraud), CareerAgent uses **Passive Extension Crowdsourcing**:

### How It Works in 4 Steps:
1. **Human Action:** An active job seeker browsing Chrome visits a job posting on an obscure startup career page or a proprietary corporate ATS that is not in `providers.json`.
2. **Universal Client Detection:** The CareerAgent Chrome Extension inspects the loaded DOM using universal standards (detailed below) and detects a valid job description.
3. **Lightweight Ping:** The extension computes the SHA-256 fingerprint and sends a lightweight background HTTP POST:
   ```json
   POST https://api.careeragent.fyi/v1/jobs/discover
   {
     "fingerprint": "a4f89c...",
     "url": "https://careers.company.com/jobs/98214",
     "title": "Lead Platform Engineer",
     "company": "Company Name",
     "source": "extension_passive"
   }
   ```
4. **Backend Ingestion:** The Central API checks the fingerprint. If the job is brand new, Node 0 fetches the JD, runs it through the Gemini Flash-Lite slot pool, and indexes it. Within 60 seconds, that newly discovered job is live for all users.

### The 3 Technical Discovery Methods in the Extension:

#### A. Schema.org `JobPosting` JSON-LD (Covers 75%+ of All Portals)
To rank on Google for Jobs, employers embed structured JSON-LD in their pages. The extension extracts this directly without needing custom DOM selectors:
```javascript
function extractJobFromSchema() {
  const scripts = document.querySelectorAll('script[type="application/ld+json"]');
  for (const script of scripts) {
    try {
      const data = JSON.parse(script.innerText);
      const items = Array.isArray(data) ? data : [data];
      for (const item of items) {
        if (item['@type'] === 'JobPosting' || item['@type']?.includes('JobPosting')) {
          return {
            title: item.title,
            company: item.hiringOrganization?.name || window.location.hostname,
            url: item.url || window.location.href
          };
        }
      }
    } catch (e) {}
  }
  return null;
}
```

#### B. OpenGraph & Semantic DOM Fallback
For legacy or enterprise SPAs lacking JSON-LD:
- Inspects `<meta property="og:title">`, `<meta property="og:url">`, `<meta property="og:site_name">`.
- Confirms presence of an application form/button and job description keywords (`responsibilities`, `qualifications`, `requirements`).

#### C. Aggregator Redirect Interception (LinkedIn / Naukri / Indeed)
When a user clicks "Apply on company website" on LinkedIn or Naukri:
- The extension listens to `chrome.webNavigation.onCompleted`.
- Resolves the tracking redirect chain to the final destination ATS URL.
- Strips UTM tracking junk via canonicalization regex and captures the clean primary-source job URL.

### Advantages of Passive Extension Crowdsourcing:
- **Zero Bot Blocking:** The human applicant already bypassed Cloudflare/DataDome simply by opening the page in their regular browser.
- **Zero Compute Friction:** Consumes negligible CPU (<1ms) compared to running headless Chromium scrapers.
- **Infinite Coverage:** Automatically indexes the long tail of 10,000+ niche companies and GCCs globally.

---

## 5. Candidate Monetization: Why Users Pay for `app.careeragent.fyi`

A generic "AI resume bullet rewriter" is a commodity—anyone can paste text into ChatGPT or Gemini for free. 

The paid tier (\$5–\$9/month) succeeds by eliminating the **relentless operational miseries of job hunting**:

| Pain Point | Free Chatbots (Gemini / ChatGPT) | CareerAgent Pro ($7/mo) |
| :--- | :--- | :--- |
| **Workday / ATS Form Fatigue** | Cannot interact with web pages | **1-Click Autofill Extension:** Automatically fills 5-page Workday/Taleo portals, answers screening questions, uploads resume in 15 seconds. |
| **Missing Application Window** | No real-time data | **Sub-10-Min Instant Alerts:** Instant Telegram/WhatsApp ping the moment a matching role drops on Greenhouse/Workday (before LinkedIn indexes it). |
| **Disappearing JDs Before Interviews** | None | **Permanent JD Snapshot Vault:** Archives the exact JD at time of application. 1-click generates an interview preparation cheat sheet even if the company deletes the posting. |
| **Ghost Jobs & Stale Listings** | Unaware of listing age | **Ghost Job & Velocity Meter:** Flags listings active >90 days or where applicant caps have already been exceeded. |
| **Application Chaos** | Manual Excel sheets / Notion | **Automated Kanban Tracker:** Auto-detects form submission and logs company, title, date, and link into an application board with zero manual entry. |

---

## 6. Competitive Positioning: CareerAgent vs. Simplify.jobs

| Dimension | Simplify.jobs | CareerAgent |
| :--- | :--- | :--- |
| **Target Audience** | US College Students & Interns (New Grads) | **Global Experienced Engineers & Tech Professionals** |
| **Regional Depth** | 90% US Tech Hubs (SF, NYC, Seattle) | **India, GCCs, Europe, and Global Remote** |
| **Company Coverage** | Silicon Valley VC Startups + US Big Tech | **Enterprise IT (TCS, Infosys, Capgemini), GCCs, Global Enterprise, & Tech** |
| **Data Ingestion** | User-submitted links + Paid employer listings | **Autonomous 24/7 User 0 Crawler** (15,000+ live jobs) + **Passive Crowdsourcing** |
| **Extraction Quality**| Raw unstructured JD text | **Strict Normalized Schema** (`yoe_min`, `tech_stack`, `clearance`, `salary`) |
| **Monetization** | B2B Employer Recruiting Fees + Simplify+ ($10–$15/mo) | **Candidate Pro Subscription** ($5–$9/mo) |

---

## 7. Action Plan & Rollout Sequence

1. **Phase 1: Ingestion & Seed Database (Current)**
   - Complete 24/7 background crawl across all 127 targets in `providers.json`.
   - Run AI enrichment via Gemini Flash-Lite slot pools.
   - Master catalog: 30,000+ verified active jobs.

2. **Phase 2: Central API & Ingestion Hardening**
   - Standardize `POST /v1/jobs/discover` on `api.careeragent.fyi` to accept crowdsourced URLs from the extension.
   - Deploy deterministic SHA-256 fingerprint checks.

3. **Phase 3: Open-Source `career-agent` Client & Chrome Extension**
   - Package the local client with embedded SQLite and Chrome Extension.
   - Release under **AGPLv3** to protect against closed proprietary forks.
   - Launch on GitHub to capture developer interest and invite community PRs for regional company providers.

4. **Phase 4: Web Application (`app.careeragent.fyi`) Launch**
   - Deploy hosted web client for non-technical users.
   - Integrate Stripe for \$7/month Pro tier (Instant Alerts + Workday Autofill + JD Snapshot Vault).

