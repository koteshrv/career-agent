# 03 Technology Stack

- **Purpose**: inventory of runtimes, frameworks, data stores, AI models and payments per part, with the version and the file it comes from.
- **Audience**: engineers.

The system runs on Node 24 (api, web tooling), Python 3.12 (seeder), Fastify 5, Postgres 16 with pgvector, Redis 7 and Meilisearch (search).
AI is Gemini and Gemma over REST plus local Ollama `nomic-embed-text` embeddings; billing is Razorpay over plain `fetch`.
Versions shown are the declared ranges in each `package.json` / `requirements.txt` at the time of writing; the lockfile has the exact resolved version. A "why chosen" column is deliberately absent; where the reason matters see page 11.

> **Self-host mode.** The self-host compose project (`docker-compose.yml` at the repository root) builds `api` (Dockerfile target `selfhost`), `web` (`web/Dockerfile.selfhost`, `VITE_APP_MODE=selfhosted`), `crawler` (`seeder/Dockerfile`, `CRAWLER_MODE=selfhost`), plus `pgvector/pgvector:pg16` and `redis:7-alpine`. No Meilisearch, S3 store, LaTeX worker, Razorpay or Turnstile is involved. AI goes through `api/src/ai` (see `api/docs/AI_PROVIDERS.md`). See [docs/ARCHITECTURE.md](../ARCHITECTURE.md).

---

## 1. Per-part tables

### 1.1 `api/`

| Component | Technology | Version and source | Role |
| --- | --- | --- | --- |
| Runtime image | Node (Alpine) | `24-alpine` (`api/Dockerfile`) | Build and run container; `engines` is `>=20` (`api/package.json`) |
| HTTP | Fastify | `^5.12.8` (`api/package.json`) | Routes, error handling. Chosen for low memory on a small host (`api/docs/SYSTEM_DESIGN.md`) |
| Headers | `@fastify/helmet` | `^13.1.1` | Security headers |
| CORS | `@fastify/cors` | `^11.3.0` | Web and extension origins |
| JWT | `@fastify/jwt` | `^10.2.7` | Signed tokens |
| Postgres client | `pg` | `^8.23.0` | Pools `pool`, `readPool`, `bgPool` |
| Search engine client | Meilisearch over native `fetch` | no SDK dependency; client in `api/src/meili/client.ts` | Free-text and sector search, sync worker (`src/meili/sync.ts`); index `jobs_in` (live, India) and `jobs` (frozen) |
| Redis client | `ioredis` | `^6.0.0` | Rate limits, caches, Gemini slot cooldowns |
| Outbound HTTP | `undici` | `^8.12.4` | Upstream calls |
| Web push | `web-push` | `^3.6.7` | Match alerts |
| Images | `pngjs`, `jpeg-js` | `^7.0.0`, `^0.4.4` | Logo size checks, pure JS |
| LaTeX worker | TeX Live (Alpine packages) | `texlive-latex-base`, `-extra`, `fonts-recommended` (`api/Dockerfile`, stage `latex`) | Separate container compiling resumes to PDF |
| Dev DB | `postgres:16-alpine` | `api/docker-compose.yml` | Local only; production and self-host use `pgvector/pgvector:pg16` (see section 3, item 7) |
| Dev cache | `redis:7-alpine` | `api/docker-compose.yml` | Local only |
| Default AI chain | Gemini | `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` (`api/src/saas/gemini-pool.ts`) | Evaluate, draft, tailor, import; the slot pool multiplies free-tier quota |
| Answer AI chain | Gemma | `gemma-4-26b-a4b-it`, `gemma-4-31b-it` (`api/src/saas/gemini-pool.ts`) | Form answers; Gemma is unbilled (`api/src/saas/caps.ts`) |
| Embeddings | Ollama `nomic-embed-text` (768 dims) | `api/src/saas/embed.ts`; fallback `gemini-embedding-2` | Vectors for matching; a local GPU avoids per-token cost |
| Payments | Razorpay REST, native `fetch` | no SDK (`api/src/saas/razorpay.ts`) | Orders, payment checks, webhook HMAC |
| Language tooling | TypeScript, tsx, Vitest | `^5.5.4`, `^4.7.1`, `^4.1.11` (`api/package.json`) | Typecheck, dev run, tests |

### 1.2 `web/`

| Component | Technology | Version and source | Role |
| --- | --- | --- | --- |
| Node tooling | Node | `24.18.0` (`web/.node-version`) | Build and script runtime |
| UI | React, React DOM | `^19.2.8` (`web/package.json`) | App and admin UI |
| Routing | React Router DOM | `^7.18.4` | Client routing |
| Build | Vite, `@vitejs/plugin-react` | `^8.3.0`, `^6.1.1` | Dev server and bundles |
| Data fetching | SWR | `^2.5.1` | Client cache |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`, `@tailwindcss/postcss`) | `^4.3.3` | Utility CSS |
| Class helpers | `tailwind-merge`, `clsx` | `^3.7.0`, `^2.1.1` | Class composition |
| Bot check | `@marsidev/react-turnstile` | `^1.6.1` | Turnstile widget |
| PDF text | `pdfjs-dist` | `^6.4.299` | Client-side resume text extraction |
| Sanitising | `dompurify` | `^3.4.16` | Job description HTML |
| Markdown | `react-markdown`, `remark-gfm` | `^10.1.0`, `^4.0.1` | JD and help text |
| Icons | `lucide-react` | `^1.47.0` | UI icons |
| Lint | Oxlint | `^1.81.0` | Linter |
| Tests | Node test runner | `node --test 'scripts/*.test.ts'` (`web/package.json`) | Script unit tests |
| TypeScript | TypeScript | `~6.0.2` | Typecheck |
| Payment UI | Razorpay `checkout.js` | loaded from `https://checkout.razorpay.com/v1/checkout.js` (`web/src/pages/billing/Checkout.tsx`) | Checkout modal (hosted only) |

### 1.3 `seeder/`

| Component | Technology | Version and source | Role |
| --- | --- | --- | --- |
| Runtime | Python slim Bookworm | `3.12-slim-bookworm` (`seeder/Dockerfile`, `seeder/Dockerfile.enricher`) | Crawler and enricher images |
| Provider modules | Node | Node 20 in the hosted image, Node 24 in the self-host stage (`seeder/Dockerfile`); engines `>=18` (`seeder/sources/package.json`) | Runs vendored ESM provider modules `sources/providers/*.mjs` |
| Browser | Playwright Chromium | `1.62.1` (`seeder/sources/package.json`) | JS-rendered descriptions |
| Stealth | `playwright-extra`, `puppeteer-extra-plugin-stealth` | `^4.3.6`, `^2.11.2` | Bypass bot checks on protected boards |
| HTTP | `httpx` | `>=0.27.0` (`seeder/requirements.txt`) | Async fetching |
| Database | SQLAlchemy, `psycopg[binary]` | `>=2.0.0`, `>=3.1` | Local SQLite state and direct Postgres upserts |
| Validation | Pydantic | `>=2.0.0` | Record schemas |
| HTML | BeautifulSoup4 | `>=4.12.0` | Description cleaning |
| Metrics | psutil | `>=5.9.0` | CPU and memory checks |
| AI | Gemini REST | chain starts `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, then `gemini-2.5-flash`, `gemini-2.5-flash-lite` and newer flash models (`seeder/extractor/ai_extractor.py`) | Structured job fields |

### 1.4 `extension/`

| Component | Technology | Version and source | Role |
| --- | --- | --- | --- |
| Framework | WXT, `@wxt-dev/module-react` | `^0.21.4`, `^1.2.2` (`extension/package.json`) | Manifest V3 build |
| UI | React, React DOM | `^18.3.1` | Side panel and popup |
| Styling | Tailwind CSS v3, PostCSS, autoprefixer | `^3.4.17`, `^8.4.49`, `^10.4.20` | Styles scoped to side panel and injected UI |
| Icons | `lucide-react` | `^1.16.0` | Icons |
| Test DOM | `jsdom` | `^30.1.1` | Autofill unit tests |
| TypeScript, runner | TypeScript, tsx | `^5.7.2`, `^4.23.15` | Typecheck and `tsx --test` |
| Types | `@types/chrome` | `^0.0.308` | Chrome APIs |

### 1.5 Hosted infrastructure (private tooling)

| Component | Technology | Role |
| --- | --- | --- |
| Database | `pgvector/pgvector:pg16` | Primary Postgres |
| Cache | `redis:7-alpine` | Rate limits, caches, slot cooldowns |
| Search | `getmeili/meilisearch` | Search index for jobs; memory-capped container, loopback only |
| Object store | SeaweedFS | S3-compatible store for resume files |
| Tunnel | outbound-only tunnel agent | Public ingress, no open inbound ports |
| Ollama proxy | Caddy | Adds bearer auth in front of Ollama |
| Egress routes | One egress container per route | Crawler egress |
| Embedding server | Ollama | Serves `nomic-embed-text` on the worker host |
| Monitoring | Prometheus, Grafana, Loki, Promtail, Node Exporter, cAdvisor, Alertmanager | Metrics and logs |
| Batch pipeline | timers and services | Periodic crawl, continuous enrichment, supervisor |

The compose files, timers and release scripts for these are kept in private ops tooling and are not part of this repository.

---

## 2. Cross-cutting facts

### 2.1 Data stores

- **Postgres 16 with pgvector**: the hosted primary is tuned for a small host (shared buffers around a third of RAM, `work_mem` single-digit MB, `jit=off`, `random_page_cost` near 1.5, `max_connections=150`, capped WAL size). Exact values live in the private deployment config.
- Physical replication between hosts was rejected: `pg_trgm` indexes depend on `char` signedness, which differs between ARM64 and x86_64.
- **Redis 7**: rate limits, caches and Gemini slot cooldown keys (prefix `ratelimit:gemini-slot:<id>` [INFERRED]).
- **Meilisearch**: India-only live index `jobs_in` plus a frozen full index `jobs`; see `api/docs/MEILISEARCH.md`.
- **S3-compatible store** (SeaweedFS): resume files, encrypted by the API before upload (`api/src/saas/storage.ts`).

### 2.2 AI providers

- Gemini is called over REST with no SDK (`api/src/saas/gemini-pool.ts`); slots rotate across comma-separated keys and models with quota cooldowns and Pacific-midnight resets.
- The seeder chain extends to newer flash models (`seeder/extractor/ai_extractor.py`).
- Embedding fallbacks `gemini-embedding-2`, `gemini-embedding-001` (`api/src/saas/caps.ts`).
- Ollama runs on the worker host behind a bearer-auth proxy. A GPU speeds it up but is not required.
- Self-host: `api/src/ai` provides `gemini`, `openai_compat`, `anthropic` and `none` providers, and `bridge/bridge.mjs` exposes a locally logged-in CLI as an `openai_compat` endpoint.

### 2.3 Billing

Razorpay is called with HTTP Basic auth over `fetch` (`api/src/saas/razorpay.ts`); webhook signatures are HMAC-SHA256, compared in constant time by `hmacMatches`. Plans are one-time 30-day passes; a daily timer reconciles pending payments.

### 2.4 Hosts and edge

- Core services of the hosted main host are CPU-pinned so crawling-related load on the same box cannot starve the API.
- The cron endpoints (`/v1/cron/*`) are called by the operator's scheduler; there is no in-process scheduler for them.
- The edge provides: tunnel for `api.careeragent.fyi`, static hosting for `careeragent.fyi`, an access gateway in front of the operator dashboards, and Turnstile on search. The sitemap host is `jobs.careeragent.fyi` (`web/public/robots.txt`).

---

## 3. Version splits across the repository

| # | Split | Evidence |
| --- | --- | --- |
| 1 | Node: 24 (api image, web tooling, self-host seeder stage), 20 (hosted seeder provider modules) | `api/Dockerfile`, `web/.node-version`, `seeder/Dockerfile`; api `@types/node ^20` lags its image |
| 2 | Python: 3.12 in the seeder only | `seeder/Dockerfile` |
| 3 | React: 19 in web, 18 in the extension | `web/package.json`, `extension/package.json` |
| 4 | Tailwind: v4 in web, v3 in the extension | `web/package.json`, `extension/package.json` |
| 5 | TypeScript: `~6.0.2` in web, `^5.x` in api and extension | `web/package.json`, `api/package.json` |
| 6 | Vitest 4 in the api; the web uses the Node test runner, the extension uses `tsx --test` | `api/package.json`, `web/package.json`, `extension/package.json` |
| 7 | Local dev DB image `postgres:16-alpine` has no pgvector; production and self-host use `pgvector/pgvector:pg16` | `api/docker-compose.yml`, `docker-compose.yml` |

What the split means for a developer: Tailwind and React differ between web and extension, so shared component code cannot be copied across without changes; a local `docker compose up` in `api/` lacks the vector extension [INFERRED], so vector features need the root compose project or a pgvector image.
