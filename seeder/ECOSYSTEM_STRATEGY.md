> STALE (Nov 2026): historical strategy draft. The shipped shape is FOSS self-host + hosted SaaS + crowdsourced sensors; "zero SaaS" below no longer holds. See career-agent-infra/docs/STATUS.md.

# CareerAgent: Open Community Platform & Anti-Scrape Architecture

**Document Version:** 3.0 (Pure Open-Source & Public Good)  
**Status:** Canonical Strategic Blueprint  
**Philosophy:** 100% Free for Job Seekers. Zero SaaS Paywalls. Ironclad Database Protection.

---

## 1. The Core Philosophy

CareerAgent rejects the predatory job board model.
- **No SaaS subscriptions.**
- **No gated features.**
- **No paywalls on the Chrome Extension.**
- **No sign-in walls on public search.**

The Chrome Extension is **100% free** so hundreds of thousands of job seekers install and use it. The Web Directory (`jobs.careeragent.fyi`) is **100% free** so candidates find un-ghosted jobs without friction.

The single defensive priority of this project is:
> **Keep the platform completely free for real humans, while making it mathematically and technically impossible for competitors or bots to clone or dump the database.**

---

## 2. The 3 Pillars of the Ecosystem

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│ 1. THE CHROME EXTENSION & DESKTOP (100% FREE & OPEN SOURCE)                     │
│ Repo: github.com/koteshrv/career-agent                                          │
│ • 1-Click Workday, Taleo, Greenhouse autofill (100% Free).                      │
│ • Local application tracker Kanban board.                                       │
│ • Real-time Telegram/email alerts for newly dropped jobs.                       │
│ • Community-maintained provider adapters (sources/providers/).                  │
│ • Passive Discovery: Discovers new company portals as real users browse.        │
└────────────────────────────────────────┬────────────────────────────────────────┘
                                         │ Passive URL pings
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ 2. USER 0 / THE TRACKER (Private Ingestion Engine)                              │
│ Repo: career-agent-seeder (Runs 24/7 on Pi 5 + i5 behind WireGuard)             │
│ • The "BitTorrent Super-Seeder" of the network.                                 │
│ • Continuous deep crawl of 127+ (expanding to 500+) enterprise career boards.   │
│ • Verifies user-reported URLs via lightweight HTTP checks (Zero fake data).     │
│ • Enriches JDs via Gemini Flash-Lite slot pools at $0.00 compute cost.          │
│ • Feeds the central SQLite/Postgres master database.                            │
└────────────────────────────────────────┬────────────────────────────────────────┘
                                         │ Filtered search results
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ 3. THE PUBLIC DIRECTORY (100% Open & Fast)                                      │
│ Domain: jobs.careeragent.fyi                                                    │
│ • No sign-up required. Zero login walls.                                        │
│ • Factual filters: True YOE (0-2 YOE entry-level), tech stack, remote policy.   │
│ • Direct primary-source ATS apply links.                                        │
│ • Anti-Cloning Shield: Max 100 jobs depth per query (Stops database dumpers).    │
└─────────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. The 4 Anti-Cloning Shields (Protecting the Data Moat)

To prevent any third-party bot, competitor, or script from dumping the 38,000+ job database, the API enforces 4 strict rules:

### Shield 1: The Hard Search Depth Ceiling (`offset <= 100`)
- Standard scrapers attempt to dump databases using incremental offset pagination:
  `GET /v1/jobs?offset=0`, `GET /v1/jobs?offset=50`, `GET /v1/jobs?offset=100`...
- **The Defense:** The API enforces a hard ceiling: `offset + limit <= 100`.
- If an unauthenticated user or script requests `offset > 100`, the API returns `{"jobs": [], "has_more": false}`.
- **Why this works:** A human candidate never reads past 100 jobs in a single search. A bot is completely blocked from paginating through the 38,000-job catalog.

### Shield 2: Cloudflare DataCenter ASN Blocking
- Over 95% of scraping bots run from cheap cloud servers (AWS EC2, DigitalOcean, Hetzner, OVH, GCP).
- Real candidates search from residential broadband and mobile networks (Airtel, Jio, Comcast, Vodafone).
- **The Defense:** Cloudflare WAF automatically challenges or blocks automated traffic originating from data-center ASNs, stopping headless cURL/Puppeteer scripts before they ever touch your server.

### Shield 3: Search Payload Stripping
- When `GET /v1/jobs` returns search results, it returns:
  `id`, `title`, `company`, `location`, `yoe_min`, `yoe_max`, `tech_stack`, `remote_policy`, `url`, `created_at`.
- It **never returns the 10,000-character raw JD description in search lists**.
- To read or apply, candidates click the direct ATS link.
- **Why this works:** Even if an entity scrapes search cards, they only receive links that are already public on Google, not your proprietary cleaned JD text.

### Shield 4: IP Rate Limiting
- Enforced at both Cloudflare and the FastAPI application layer:
  - Max **60 requests per minute** per IP.
  - Max **300 requests per day** per IP.
- A human searching 20 times a day will never notice this limit. An automated script attempting to brute-force all tech stack combinations hits HTTP 429 within minutes.

---

## 4. The BitTorrent Seeder / Leecher Dynamic

In the CareerAgent network:
1. **User 0 (Your Seeder):** Functions as the **Initial Super-Seeder**. It guarantees the initial swarm of 38,000+ jobs is fresh, verified, and continuously refreshed.
2. **The Extension Users (Peers):** Act as distributed scouts. When an extension user applies to an obscure company board or startup:
   - The extension sends the canonical URL and title to `POST /v1/jobs/discover`.
3. **Deterministic Verification:**
   - The central tracker checks: `SHA256(canonical_url + "|" + normalized_title)`.
   - The tracker performs a lightweight 50ms HTTP `HEAD`/`GET` request to verify the URL is live (HTTP 200) and matches the company.
   - If valid, Node 0 queues it for Gemini Flash-Lite enrichment and seeds it to the global directory.

---

## 5. Operations & Financial Reality

- **Operational Costs:**
  - Raspberry Pi 5 + i5 host electricity: ~\$10/month.
  - ProtonVPN WireGuard tunnel: ~\$5/month.
  - Gemini Flash-Lite slot pool: **\$0.00** (Google AI Studio free tier).
  - Cloudflare Pages + DNS + CDN: **\$0.00** (Cloudflare free tier).
  - **Total Monthly Cost:** **~\$15 to \$20 / month**.
- Because the operating cost is negligible, the project never needs to compromise its values by paywalling candidates or putting ads on job seekers.

---

## 6. Summary: The Final Ecosystem Rules

1. **Every tool is 100% free** (Extension, Autofill, Web Search, Alerts).
2. **The Provider Catalog is open source** (Community contributes company scrapers).
3. **The Data Moat is protected** (100-job search ceiling + Cloudflare datacenter blocking prevents database theft).
