# 01 High-Level Design

- **Purpose**: high-level design of CareerAgent: who uses it, which parts make it up, how they connect, and the privacy and capacity properties the code evidences.
- **Audience**: engineers.

CareerAgent reads employer ATS boards directly, enriches each posting, and lets people search, rank, evaluate and apply.
The hosted deployment runs four parts (api, web, seeder, extension) behind a CDN / edge cache, with the API and database on one host and the crawler on a worker host.
User free text is encrypted at rest, client IPs are stored only as HMAC hashes, and the web app keeps no profile data in browser storage.
See page 02 for component detail and pages 04a to 04c for routes.

> **Self-host mode.** `SELFHOST=1` (API), `VITE_APP_MODE=selfhosted` (web) and `CRAWLER_MODE=selfhost` (seeder) turn the same code into a single-user local install with no accounts, billing or edge cache. This page describes the hosted deployment. See [docs/ARCHITECTURE.md](../ARCHITECTURE.md) and [api/docs/SELFHOST.md](../../api/docs/SELFHOST.md).

---

## 1. What CareerAgent is and who uses it

Upstream ATS systems (Greenhouse, Lever, Workday, Ashby, SmartRecruiters) are treated as the source of truth for open positions (`api/docs/SYSTEM_DESIGN.md`). The system crawls those boards, normalizes and de-duplicates postings, extracts structured criteria, and offers fit scoring and application autofill (`seeder/AGENTS.md`, `extension/AGENTS.md`).

| Persona | What they do | Evidence |
| --- | --- | --- |
| Anonymous visitor | Browses and searches jobs with no account; a Turnstile token is exchanged at `POST /v1/auth/session`; daily row limits per principal tier. | `web/docs/ARCHITECTURE.md`, `api/src/app.ts`, `api/src/quota.ts` |
| Signed-in candidate | Passwordless sign-in by emailed 6-digit code (`POST /v1/auth/email/start`, `/verify`) or OAuth (`GET /v1/auth/oauth/:provider`); stores profile, resumes, pipeline; uses AI evaluate, tailor and LaTeX PDF. | `api/src/saas/auth.ts`, `api/src/saas/ai.ts`, `api/src/latex-worker.ts` |
| Extension user | Chrome MV3 extension: extracts postings, scores fit in a side panel, autofills ATS forms. | `extension/AGENTS.md`, `extension/src/lib/autofill/index.ts` |
| Operator | Uses an admin console and private ops dashboards behind an access-controlled hostname and an email allow-list. | `web/src/admin/` |
| Seeder ("User 0") | Crawls curated and enumerated boards on a worker host, spreading requests over several egress routes. | `seeder/runner.py` |
| Self-hoster | Runs everything locally for one person, with their own AI provider. | `docs/ARCHITECTURE.md` |

---

## 2. The parts

| Part | Role | Stack | Runs on | Notes |
| --- | --- | --- | --- | --- |
| `api/` | REST API, search, AI, billing, sync, LaTeX worker | Node 24 (`node:24-alpine`), TypeScript, Fastify 5, Postgres 16 + pgvector, Redis 7, Meilisearch (search index, separate container) | Docker Compose on the main host | No `POST /v1/jobs` route (`api/migrations/0069_drop_job_submissions.sql`). Released by private release scripts. |
| `web/` | SPA: search, matches, tailoring, pipeline; admin console | TypeScript, React, Vite, Tailwind | Static hosting behind the CDN (`careeragent.fyi`) | No profile PII in browser storage (`web/src/lib/profileStorage.ts`). |
| `seeder/` | Crawler, JD fetcher, Gemini enrichment | Python 3.12, Playwright bridge, SQLite queue, psycopg2 | Containers on a worker host | India batch every 2 h, Worldwide every 6 h; direct upsert via `upsert_jobs` (`seeder/database/pg.py`). |
| `extension/` | Chrome extension | TypeScript, WXT, React, Manifest V3 | Chrome Web Store | Version in `extension/package.json`. |
| `bridge/` | Optional self-host AI bridge | Node (single file) | The user's own computer | `bridge/bridge.mjs`, [BRIDGE_SECURITY](../BRIDGE_SECURITY.md). |
| Private ops tooling | Compose files, timers, monitoring, release scripts | Compose, shell | Hosted hosts | Not in this repository. There is no CI; releases are local. |

---

## 3. System context

```mermaid
flowchart TD
    subgraph Users ["Actors and clients"]
        Anon["Anonymous visitor"]
        User["Signed-in candidate"]
        Admin["Operator"]
        Ext["Chrome extension"]
    end
    subgraph Edge ["CDN / edge cache"]
        Pages["Static web: careeragent.fyi"]
        Turnstile["Turnstile"]
        Tunnel["Tunnel: api.careeragent.fyi"]
    end
    subgraph Main ["Main host"]
        API["api :3000"]
        LaTeX["latex worker :3100"]
        PG[("Postgres 16 primary")]
        Redis[("Redis 7")]
        S3[("S3-compatible object store")]
        Meili[("Meilisearch")]
    end
    subgraph Worker ["Worker host"]
        Lanes["Egress routes"]
        Seeder["seeder crawler"]
        Enricher["enricher loop"]
        Ollama["Ollama embeddings"]
    end
    subgraph Third ["Third parties"]
        ATS["ATS boards"]
        Gemini["Gemini API"]
        Razorpay["Razorpay"]
        Discord["Discord and Telegram"]
    end
    Anon --> Pages
    Anon --> Turnstile
    User --> Pages
    Pages --> Tunnel
    Ext --> Tunnel
    Ext --> ATS
    Admin --> Tunnel
    Tunnel --> API
    API --> PG
    API --> Redis
    API --> S3
    API --> Meili
    API --> LaTeX
    API --> Razorpay
    API --> Gemini
    API --> Discord
    API --> Ollama
    Seeder --> Lanes --> ATS
    Seeder --> Enricher
    Enricher --> Gemini
    Enricher -->|"direct SQL upsert"| PG
```

*System context: clients and the edge in front, the main host serving and storing, the worker host crawling and writing straight into Postgres.*

---

## 4. Privacy design

### 4.1 Where no login is needed

- `GET /v1/jobs`, `GET /v1/jobs/:id`, `GET /v1/cities`, `GET /v1/companies`, `GET /v1/logos/:company` and `GET /v1/pricing` need no login (`api/src/app.ts`, `web/openapi.yaml`, `api/src/saas/pricing.ts`).
- `GET /v1/feed/jobs` is not anonymous: it needs a node token in `x-node-token` (`api/src/saas/feed.ts`).
- The seeder uses only public ATS endpoints and Playwright DOM extraction, with no employer credentials (`seeder/runner.py`).

### 4.2 Where PII is limited

1. **Web**: profile, resumes, drafts and pipeline live in volatile React state, cleared on sign-out; only presentation preferences use `localStorage` (`web/src/lib/profileStorage.ts`).
2. **At rest**: user free text is sealed with AES-256-GCM (`sealJson`) using `FILE_ENC_KEY`, with AAD from record keys (`api/src/saas/sync.ts`, `api/src/saas/storage.ts`).
3. **IPs**: raw IPs are not stored; `hashClientIp` uses HMAC-SHA256 keyed by `config.ipSalt` over a key that truncates IPv6 to /64 (`api/src/app.ts`, `api/src/errorLog.ts`).

```ts
export function hashClientIp(ip: string): string {
  return crypto.createHmac('sha256', config.ipSalt).update(ipKey(ip)).digest('hex');
}
```

4. **Extension**: contact info, answers and tracked applications stay in `chrome.storage.local` (`extension/src/lib/storage.ts`).
5. **AI prompts**: autofill fields matching `EEO_RE` and `SENSITIVE_RE` are filled locally and not sent to the LLM (`api/src/saas/ai.ts`); the shared autofill cache key hashes only platform and normalized labels.
6. **Public counters**: view and apply statistics show only aggregate counts above a minimum.

---

## 5. Core capabilities

### 5.1 Search

- Free-text and sector search runs on Meilisearch: the live India index `jobs_in`, and the frozen full index `jobs` for searches whose country filter excludes India. Outside India, a Meilisearch failure falls back to Postgres full-text over `jobs.search_tsv` with `search.note = 'slower_outside_india'`. India searches do not fall back. Without `MEILI_URL` the API returns 503 `search_unavailable`. Feeds with no search words use Postgres (`searchJobRowsUncached` in `api/src/app.ts`).
- Meilisearch bounds: `searchCutoffMs` 1500, `maxTotalHits` 5000 (`api/src/meili/sync.ts`). The pool statement timeout `DB_STATEMENT_TIMEOUT_MS` defaults to 10,000 ms (`api/src/config.ts`). Detail in page 04c and `api/docs/MEILISEARCH.md`.

### 5.2 Ranking

- Matching runs via `POST /v1/cron/match` (`api/src/saas/matching.ts`): stage 1 candidate retrieval with pgvector over 768-dimension embeddings (Ollama `nomic-embed-text`, Gemini fallback), stage 2 in-memory scoring.
- Stored per-user ranking lives in `user_rank_scores` (page 04c, `api/docs/RANKING.md`). The account sync also keeps cached scores in `user_job_scores` (`api/src/saas/sync.ts`, `api/schema.sql`).

### 5.3 AI layer

- Gemini key pool (`api/src/saas/gemini-pool.ts`): flash-lite models for evaluation, Gemma models for answers. Exact defaults are in that file.
- `POST /v1/ai/evaluate` (`api/src/saas/ai.ts`) and `POST /v1/ai/tailor` (with a factual check in `api/src/saas/tailor.ts`).
- LaTeX worker on :3100 (`api/docker-compose.yml`) with a hardcoded 20 s compile timeout (`api/src/saas/latex.ts`) and no network.
- Self-host swaps the key pool for one provider layer (`gemini`, `openai_compat`, `anthropic`, `none`); see `api/docs/AI_PROVIDERS.md`.

### 5.4 Billing

- Razorpay checkout and confirm (`POST /v1/billing/checkout`, `/confirm`) and webhook `POST /v1/billing/webhooks/razorpay`, with HMAC-SHA256 verification (`api/src/saas/razorpay.ts`, `api/src/saas/billing.ts`).
- Free: 10 credits (`api/src/saas/credits.ts`). Plus and Pro are 30-day passes with more credits; Pro adds instant alerts (`api/src/saas/pricing.ts`). Legacy `basic` resolves to Pro (`api/src/saas/credits.ts`). Current prices and credit counts are in `api/src/saas/pricing.ts`.
- Credit weights, overridable by `AI_CREDIT_WEIGHTS`: evaluate 0.5, bulk evaluate 2 flat, draft 0.5, tailor 1, resume import 0.5, extension answer 0.25 (`api/src/saas/credits.ts`).
- Not present in self-host mode.

### 5.5 Extension

- Platform detection and extractors (`extension/src/lib/autofill/platform.ts`), autofill (`extension/src/lib/autofill/index.ts`), a submit watcher (`extension/src/lib/submit-watch.ts`), and an origin-checked bridge to the web app limited to 30 requests per minute (`extension/entrypoints/background.ts`).

### 5.6 Alerts

- `src/notify.ts` sends operator alerts to Discord (`DISCORD_WEBHOOK_URL`) and Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) (`api/src/notify.ts`).
- `POST /v1/cron/digest` emails opted-in Pro users (`api/src/saas/digest.ts`).

---

## 6. Bounds evidenced in code

- **Rate limits**: Redis sliding window in `checkRateLimit` (`api/src/redis.ts`). Per-route numbers are in the route registrations (page 04a).
- **Caches**: feed snapshots (`api/src/feedSnapshots.ts`); keep-warm sweep every 60 s (`api/src/warm.ts`); logo cache (`api/src/logos.ts`).
- **Account sync caps** (`api/src/saas/sync.ts`): `PIPELINE_MAX = 2000`, `DRAFTS_KEEP = 24`, `ANSWERS_KEEP = 200`, `SCORES_MAX = 5000`, `DETAILS_CHARS = 400_000`.
- **Seeder caps**: India tail 100 boards, Worldwide tail 3,000, `SEEDER_GLOBAL_MAX_NEW = 50000`; board brake in `seeder/database/freshness.py`.
