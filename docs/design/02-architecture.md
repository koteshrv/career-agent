# 02 Architecture

- **Purpose**: component topology, hosted deployment, data flows, trust boundaries, capacity limits and documented failure modes of the hosted deployment.
- **Audience**: backend engineers.

A Fastify 5 monolith serves the public API behind a tunnel, with Postgres 16, Redis, Meilisearch and an S3-compatible store beside it.
A separate worker host is pull-only: it crawls boards over several egress routes, enriches with Gemini and writes straight into the main host's Postgres.
Trust boundaries are token or JWT based per surface; the private-network legs between the two hosts are plain HTTP and plain Postgres.

> **Self-host mode.** The single-user install collapses this topology into one `docker compose` project: nginx (`web`) in front of `api`, a `crawler` (the seeder with `CRAWLER_MODE=selfhost`), Postgres and Redis. There is no tunnel, no edge cache, no Meilisearch and no billing. The api and crawler share the database, not HTTP. See [docs/ARCHITECTURE.md](../ARCHITECTURE.md).

---

## 1. API component architecture

```mermaid
flowchart TD
    Req["HTTP request"] --> Router["Fastify hooks: onRequest, preHandler, onError"]
    Router --> RL["Redis sliding rate limiter"]
    RL --> Auth["Auth resolvers: Turnstile JWT, session cookie, extension bearer"]
    Auth --> Search["app.ts searchJobRowsUncached, src/meili/*"]
    Auth --> Feeds["feedSnapshots.ts, warm.ts"]
    Auth --> Logos["logos.ts"]
    Auth --> Sync["saas/sync.ts: sealJson AES-256-GCM"]
    Auth --> AI["saas/ai.ts, gemini-pool.ts"]
    Auth --> Bill["saas/billing.ts, razorpay.ts"]
    Search -->|"text and sector search"| Meili[("Meilisearch jobs_in, jobs")]
    Search -->|"FTS fallback outside India"| PG[("Postgres 16 + pgvector")]
    Meili -.->|"sync every minute"| PG
    Feeds --> Redis[("Redis 7")]
    Feeds --> PG
    Logos --> Redis
    Logos --> PG
    Sync --> PG
    Sync --> S3[("S3-compatible store")]
    AI --> PG
    AI --> LaTeX["latex worker :3100"]
    Bill --> PG
```

*Internal modules of `api/` and the stores each one touches.*

- `src/app.ts`: Fastify app factory with CORS, security headers, rate-limit hooks, error logging and route tables.
- `src/meili/*`: Meilisearch client, settings, mapper and sync worker (`sync.ts`, `startMeiliSync`); search routing is in `searchJobRowsUncached` (`api/src/app.ts`), see page 04c.
- `src/search/rank.ts`: Postgres query planner and ranker, kept for feeds that do not use Meilisearch; see page 04c.
- `src/logos.ts`: logo resolver with DB overrides and caches.
- `src/saas/sync.ts`: encrypted account sync.
- `src/saas/ai.ts`: Gemini orchestration with a key pool.
- `src/saas/storage.ts`: encrypted object storage using `FILE_ENC_KEY`.
- `src/latex-worker.ts`: standalone HTTP service on :3100 running `pdflatex`.
- `src/selfhost/`: the self-host-only surface (setup, boards, AI provider config), active only with `SELFHOST=1`.

---

## 2. Hosted topology

```mermaid
flowchart TB
    subgraph Edge ["CDN / edge cache"]
        Pages["Static web: careeragent.fyi"]
        Tunnel["Tunnel: api.careeragent.fyi"]
    end
    subgraph Main ["Main host"]
        Cfd["tunnel agent"]
        Api["api :3000"]
        Latex["latex :3100"]
        Pg[("postgres :5432")]
        Rd[("redis :6379")]
        Mei[("meilisearch, loopback only")]
        S3[("S3-compatible store")]
    end
    subgraph Worker ["Worker host"]
        Lanes["Egress routes"]
        Seed["seeder"]
        Enr["enricher"]
        Oll["ollama"]
    end
    Pages --> Tunnel --> Cfd --> Api
    Api --> Pg
    Api --> Rd
    Api --> Mei
    Api --> S3
    Api --> Latex
    Enr -->|"direct SQL upsert"| Pg
    Seed -->|"SQL checks"| Pg
    Api -.->|"embeddings"| Oll
    Seed --> Lanes
    Seed -->|"shared SQLite queue"| Enr
```

*The main host serves and stores; the worker crawls and writes to the main database over the private network.*

1. **Main host**: Postgres primary. Runs api :3000, postgres, redis, meilisearch (loopback only), the S3-compatible store, the LaTeX worker and the tunnel agent. No inbound router ports are open; ingress is the tunnel. The database and redis are reachable from the worker host only. The host needs its own compose override for those bindings, which lives in private ops tooling.
2. **Worker host**: pull and enrichment worker. Several egress containers, the seeder, the enricher, and Ollama (`nomic-embed-text`) for embeddings. Limited by memory: each lane costs a few GB of RAM, so the lane count is capped.

---

## 3. Data flows

### A. Job discovery and ingestion

```mermaid
sequenceDiagram
    autonumber
    participant T as batch timer
    participant S as seeder
    participant V as egress route
    participant A as ATS boards
    participant Q as SQLite queue
    participant E as enricher
    participant G as Gemini
    participant P as Postgres
    T->>S: start batch
    S->>P: read existing fingerprints
    S->>V: route HTTP and Playwright
    V->>A: crawl boards
    A-->>S: listings and descriptions
    S->>Q: enqueue postings
    E->>Q: dequeue unenriched
    E->>G: extract structured metadata
    G-->>E: JSON
    E->>P: upsert_jobs in database/pg.py
```

*Postings reach Postgres only through the enricher's direct upsert; no API route is involved.*

The write is `upsert_jobs` (`seeder/database/pg.py`). The Gemini model the enricher uses is set in seeder config and is covered on page 06. In self-host mode the same seeder runs as the `crawler` service (`CRAWLER_MODE=selfhost`), reads the boards the user selected and writes `jobs` directly.

### B. Public search

1. The SPA is served as static files from the edge (`web/docs/ARCHITECTURE.md`).
2. The client exchanges a Turnstile token at `POST /v1/auth/session` (`api/src/app.ts`).
3. It calls `GET /v1/jobs` through the tunnel; the API applies the Redis sliding-window limiter (`api/src/redis.ts`). Per-route limits are in page 04a.
4. Default feeds may come from precomputed snapshots (`api/src/feedSnapshots.ts`); requests with search words or a sector go to Meilisearch (`jobs_in` for India; the frozen `jobs` index for searches outside India, with a Postgres full-text fallback that sets `search.note = 'slower_outside_india'`). Without `MEILI_URL`, text search returns 503 `search_unavailable`. Detail in page 04c and `api/docs/MEILISEARCH.md`. (`api/docs/SYSTEM_DESIGN.md` still describes the older Postgres full-text plus JS ranker path; prefer these pages and `MEILISEARCH.md`.)

### C. Account sync and AI evaluation

1. Sign-in by emailed code or OAuth creates a `ca_session` cookie (`api/src/saas/session.ts`; routes in page 04a).
2. Profile and pipeline edits go through the sync routes, which validate input and seal free text with AES-256-GCM before writing (`api/src/saas/sync.ts`).
3. `POST /v1/ai/evaluate` checks credits, uses a Gemini key from the pool and deducts credits on success (`api/src/saas/ai.ts`). Evaluate costs 0.5 credit (`api/src/saas/credits.ts`); models and weights are on page 04b.

### D. Extension autofill

1. The content script detects the ATS platform (`extension/src/lib/autofill/platform.ts`).
2. EEO and sensitive fields are matched by `EEO_RE` and `SENSITIVE_RE` and answered locally (`api/src/saas/ai.ts`).
3. Other custom questions call `POST /v1/ai/answer-form` with a `cae_` bearer token (`api/src/saas/ai.ts`).
4. Answers are injected into the DOM and a watcher records submission (`extension/src/lib/submit-watch.ts`).

### E. Operator access

1. The operator reaches the admin console and ops dashboards through an access-controlled hostname that verifies an identity-provider JWT and an email allow-list (`ADMIN_EMAILS`).
2. The ops service reaches `/v1/admin/*` over a private socket with a shared proxy token (see the admin proxy row in section 4); actions are written to `audit_log`.
3. Details of the ops dashboards are in private tooling and not documented here.

---

## 4. Trust boundaries

| Boundary | Path | Controls | Transport and data protection |
| --- | --- | --- | --- |
| Edge to API | Internet, tunnel, api :3000 | Turnstile token exchange, Turnstile JWT, rate limiter (`api/src/app.ts`) | TLS at the edge; IPs HMAC-hashed with `IP_SALT` |
| Account surface | Web or extension to API | `ca_session` cookie with hashed token lookup, or `cae_` bearer (`api/src/saas/session.ts`) | AES-256-GCM at rest with `FILE_ENC_KEY` (`api/src/saas/sync.ts`) |
| Operator door | Operator, access gateway, ops service | Access JWT checked against the identity provider's keys; email against `ADMIN_EMAILS` | Logs are redacted |
| Admin proxy | ops to `/v1/admin/*` | Private socket only, no `cf-connecting-ip`, `x-admin-proxy-token` against `ADMIN_PROXY_TOKEN` (`api/src/saas/session.ts`) | Private network only; actions audited to `audit_log` |
| Host peering | main host to worker host | Shared token, constant-time digest | Plain HTTP on the private network |
| Seeder to DB | Worker host to Postgres | `DATABASE_URL`, role `seeder_writer` (`seeder/database/pg.py`) | Plain Postgres on the private network |
| Extension bridge | Web to extension | `externally_connectable` for `careeragent.fyi`, sender check, 30 requests per minute (`extension/entrypoints/background.ts`) | Browser process isolation |
| Self-host | Browser to local web | Loopback only; optional `SELFHOST_PASSWORD`; install token in the `/data` volume | Plain HTTP on localhost; AI key encrypted in the database |

---

## 5. Capacity limits

| Subsystem | Limit | Source |
| --- | --- | --- |
| Search page and depth | 20 rows per page (50 when filtered, `FILTERED_PAGE_SIZE`); depth 243 default (`MAX_SEARCH_DEPTH`), 2,000 broad-filter, 10,000 narrowed | `api/src/app.ts` |
| Meilisearch search | `searchCutoffMs` 1500, `maxTotalHits` 5000 | `api/src/meili/sync.ts` |
| Search cache | `SEARCH_CACHE_MS` 5 minutes | `api/src/app.ts` |
| Statement timeout | `DB_STATEMENT_TIMEOUT_MS` 10,000 ms | `api/src/db.ts`, `api/src/config.ts` |
| Pools | `DB_POOL_MAX` 10, `DB_READ_POOL_MAX` 10, `DB_BG_POOL_MAX` 2 | `api/src/config.ts` |
| Meilisearch container | memory-capped, 2 CPUs, indexing memory 1 GiB, 2 indexing threads, 1 batched task | deployment compose (private) |
| Meilisearch sync | batch 500 default; at most 2 enqueued tasks (`MAX_ENQUEUED_TASKS`) | `api/src/meili/sync.ts` |
| Pipeline per user | `PIPELINE_MAX = 2000` | `api/src/saas/sync.ts` |
| Drafts and answers | `DRAFTS_KEEP = 24`, `ANSWERS_KEEP = 200` | `api/src/saas/sync.ts` |
| Profile text | `DETAILS_CHARS = 400_000` | `api/src/saas/sync.ts` |
| India track | every 2 h during daytime hours IST only; tail 100 boards | batch timer (private); seeder config |
| Worldwide track | every 6 h, tail 3,000 boards, cap 50k new (`SEEDER_GLOBAL_MAX_NEW=50000`) | seeder config |
| Egress routes | a small fixed number, bounded by worker RAM | seeder deployment (private) |
| LaTeX | compile timeout 20 s (`TIMEOUT_MS = 20_000`); queue wait `QUEUE_WAIT_MS = 15_000` | `api/src/saas/latex.ts`, `api/src/latex-worker.ts` |

---

## 6. Failure modes

### 6.1 Host level

1. **Clock skew after reboot** on a host: containers misbehave when the clock jumps. Make sure the host's clock is synced before the container runtime starts.
2. **Compose without the host override**: recreating postgres or redis without the host-specific override drops the private-network port bindings, so the worker loses the database. Always deploy with the override file (kept in private ops tooling).
3. **WAL growth**: abandoned replication slots can fill the disk; the host config caps retention (`max_slot_wal_keep_size`). Do not remove stopped safety copies of Postgres with `--remove-orphans`.

### 6.2 Database

1. **HNSW autovacuum starvation**: autovacuum on the multi-GB `job_embeddings` HNSW index can hold disk I/O for hours. The table has autovacuum disabled and is vacuumed by hand in quiet windows.
2. **Pool starvation**: long crons use a separate `bgPool` (`DB_BG_POOL_MAX`) so user traffic keeps its own pool (`api/src/db.ts`).

### 6.2a Search (Meilisearch)

1. **Meilisearch down or unset**: text and sector searches return 503 `search_unavailable` when `MEILI_URL` is unset; an India search never falls back to Postgres, so a Meilisearch outage fails India text search (`searchJobRowsUncached` in `api/src/app.ts`). Feeds without search words keep working from Postgres.
2. **World index failure**: searches outside India read the frozen `jobs` index; if it throws, Postgres full-text runs and is slower, flagged by `search.note = 'slower_outside_india'`.
3. **OOM on large deletion batches**: this is why the container has a memory cap and only one batched task (`MEILI_EXPERIMENTAL_MAX_NUMBER_OF_BATCHED_TASKS=1`).
4. **Stale world results**: the frozen `jobs` index is no longer synced, so non-India results age.

### 6.3 Ingestion

1. **Board brake**: when more than 30% of a board's active postings vanish, the board is held (`seeder/database/freshness.py`); release uses the `RELEASE_BOARDS` override.
2. **`run.lock`**: the India and Worldwide tracks share a lock and alternate.
3. **Egress memory**: more egress containers than the worker's RAM allows will be OOM-killed.

### 6.4 AI and security

1. **Gemini quota**: single keys hit free-tier limits; the key pool rotates across keys with backoff (`api/src/saas/gemini-pool.ts`).
2. **Encoded-path auth bypass**: percent-encoded paths could skip prefix guards; the ops daemon decodes before matching and rejects bad encodings with 400.
3. **Access configuration unset**: if the access gateway's team domain or audience is empty, the ops service accepts no gateway caller instead of skipping verification.
