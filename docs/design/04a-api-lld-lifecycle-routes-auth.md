# 04a API LLD: Lifecycle, Routes and Authentication

- **Purpose**: describe how `api/` boots, which hooks every request passes, which routes exist, and how each is authenticated and limited.
- **Audience**: backend engineers.
- **Scope**: the hosted deployment. The self-host routes (`/v1/selfhost/*`, `SELFHOST=1`) are listed in section 2.1 and described in `api/docs/SELFHOST.md`.

The API is one Fastify 5 process (`api/src/index.ts`) that migrates the schema, listens on `config.port` (3000) and starts four background loops (keep-warm, rank scheduler, retention, Meilisearch sync).
It exposes roughly 230 routes. Authentication is per route: a session cookie, an extension bearer token, a node or API key, a cron token, or an admin proxy header.

## 1. Lifecycle

```mermaid
flowchart TD
  A["main() index.ts"] --> B["migrate(): advisory lock 727274"]
  B -->|"fails and READ_DATABASE_URL set"| R["start read-only, retry every 60 s"]
  B --> L["app.listen(config.port, 0.0.0.0)"]
  R --> L
  L --> W["startKeepWarm"]
  L --> K["startRankScheduler"]
  L --> T["startRetention"]
  L --> M["startMeiliSync"]
```

*Boot order: migrations run under an advisory lock before the port opens; read-only start is allowed when a read replica URL is configured.*

- Entry points: the server (`api/src/index.ts`), a migration CLI (`api/src/migrate-cli.ts`) and the LaTeX worker (`api/src/latex-worker.ts`, port 3100).
- Migration takes `pg_advisory_lock(727274)` so two booting containers cannot migrate at once (`api/src/migrate.ts`).
- If migration fails and `config.readDatabaseUrl` is set, the process starts anyway and retries every 60 s (`api/src/index.ts`).
- The four loops start after listen: `startKeepWarm`, `startRankScheduler`, `startRetention` and `startMeiliSync` (see page 04c for search). `app.close()` work is registered in `onClose` (`api/src/app.ts`).
- Plugins: `cors`, `fastifyJwt`, `helmet`, then `saasPlugin`, `statsRoutes`, `citiesRoutes`, `feedSnapshotRoutes`, `logoRoutes` (`api/src/app.ts`). With `SELFHOST=1` the `src/selfhost/` plugin replaces the account/billing surface.

### 1.1 Advisory locks

| Key | Holder | Evidence |
| --- | --- | --- |
| 727274 | migrations | `api/src/migrate.ts` |
| 727275, 727276 | matching | `api/src/saas/matching.ts` |
| 727277 | digest | comment in `api/src/saas/alerts.ts` |
| 727278 | alerts | `api/src/saas/alerts.ts` |
| 727279 | rank build | `api/src/saas/rank-build.ts` |
| 727280 | retention **and** win-back mail | `api/src/retention.ts`, `api/src/saas/mail.ts` |
| 727281 | lifecycle mail | `api/src/saas/mail.ts` |
| 727282 | Meilisearch incremental sync | `api/src/meili/sync.ts` |
| 727283 | Meilisearch nightly reconcile (04:00 UTC) | `api/src/meili/sync.ts` |

Retention and win-back share 727280, so they exclude each other.

### 1.2 Request hooks

```mermaid
sequenceDiagram
  participant C as Client
  participant H as Hooks
  participant R as Route
  C->>H: onRequest timing store (app.ts)
  H->>H: onRequest load shed (app.ts)
  H->>H: onRequest rate limit (app.ts)
  H->>H: onRequest CSRF origin check (saas/index.ts)
  H->>R: handler
  R-->>H: onSend Server-Timing (app.ts)
  H-->>H: onSend session refresh (saas/index.ts)
  H-->>C: response, then onResponse logging (app.ts)
```

*Order within each phase follows registration order [INFERRED]: the `saasPlugin` hooks run after the `app.ts` ones only if the plugin is not encapsulated.*

## 2. Route catalogue

Each entry lists the routes registered in that file. Handlers are named by the file; see pages 04b and 04c for behaviour. Treat this as a map, not a contract: the OpenAPI file `web/openapi.yaml` and the Postman collection in `api/postman/` are the contract, and `grep -rn "app\.\(get\|post\|put\|patch\|delete\)" api/src` regenerates the list.

**Public and core**

- `api/src/app.ts`: `POST /v1/jobs/check`, `GET /v1/jobs/default`, `GET /v1/jobs`, `GET /v1/jobs/suggest`, `GET /v1/jobs/:id`, `GET /v1/companies`, `GET /v1/countries`, `POST /v1/jobs/report`, `POST /v1/telemetry/heartbeat`, `POST /v1/telemetry/funnel`, `POST /v1/telemetry/autofill`, `GET /v1/intelligence/company/:slug`, `POST /v1/boards/discover`, `GET /`, `POST /v1/auth/session`, `GET /health`, `GET /v1/seo/jobs/:id`, `GET /j/:id`, `GET /v1/seo/sitemap.xml`, `GET /sitemap.xml`, `GET /v1/seo/sitemap-jobs/:name`, `GET /sitemap-jobs/:name`, `GET /robots.txt`
- `api/src/jobStats.ts`: `GET /v1/jobs/:id/stats` (public 30-day view and apply counts for one posting; `null` under a minimum, never who)
- `api/src/similarJobs.ts`: `GET /v1/jobs/:id/similar`
- `api/src/seoEntities.ts`: `GET /c/:slug` (company page), `GET /s/:skill` (skill page), entity sitemaps
- `api/src/cities.ts`: `GET /v1/cities`
- `api/src/feedSnapshots.ts`: `POST /v1/cron/feed-snapshots`
- `api/src/logos.ts`: `GET /v1/logos/:company`
- `api/src/stats.ts`: `POST /v1/cron/rollup-stats`, `GET /v1/stats/overview`, `/explore`, `/companies`, `/companies/:slug`, `/skills`, `/skills/:skill`, `/sectors/:category`, `GET /v1/status`
- `api/src/saas/pricing.ts`: `GET /v1/pricing`
- `api/src/saas/status.ts`: `GET /v1/status/public`, `POST /v1/cron/status-check`, `POST /v1/admin/incidents`, `POST /v1/admin/incidents/:id/resolve`. The website and api components are read from an uptime-monitoring service (`UPTIMEROBOT_*` variables); the in-process feed/search/AI checks are used only when those variables are unset.
- `api/src/saas/features.ts`: `GET /v1/features`, `GET /v1/admin/features`, `PUT /v1/admin/features` (feature flags)
- `api/src/saas/index.ts`: `GET /v1/config`
- `api/src/saas/events.ts`: `POST /v1/events`, `POST /v1/client-errors`
- `api/src/saas/feedback.ts`: `POST /v1/feedback`
- `api/src/saas/feed.ts`: `GET /v1/feed/jobs` (node token)

**Accounts, sync and storage**

- `api/src/saas/auth.ts`: `GET /v1/auth/session`, `POST /v1/auth/email/start`, `POST /v1/auth/email/verify`, `GET /v1/auth/oauth/:provider`, `GET /v1/auth/oauth/:provider/callback`, `POST /v1/auth/extension-token`, `POST /v1/auth/extension-token/refresh`, `POST /v1/auth/signout`, `POST /v1/cron/purge-deleted`
- `api/src/saas/account.ts`: `DELETE /v1/account` (session cookie only; body `{ confirm }` must equal the account email; 5 per hour; admin accounts refused; 204), `GET /v1/account/export` (5 per hour)
- `api/src/saas/nodeTokens.ts`: `POST`, `GET`, `DELETE /:id` on `/v1/account/node-tokens` (registered in a loop over `{ path, kind: 'node', prefix: 'cant_' }`)
- `api/src/saas/profile.ts`: `GET`/`PUT /v1/profile`
- `api/src/saas/sync.ts`: `GET`/`PUT /v1/profile/details`, `GET /v1/pipeline`, `GET /v1/pipeline/extension-stats`, `PUT`/`DELETE /v1/pipeline/:id`, `GET /v1/scores`, `GET`/`PUT`/`DELETE /v1/drafts`, `GET`/`PUT /v1/answers`, `DELETE /v1/answers/:key`, `POST /v1/account/import`
- `api/src/saas/storage.ts`: `/v1/resumes` (create, list, `:id` get/patch/delete, `:id/file-token`, `:id/file`, `:id/primary`) and `/v1/documents` (create, list, `:id/file`, delete)
- `api/src/saas/resume.ts`: `POST /v1/resume/render`, `POST /v1/resume/render-latex`
- `api/src/saas/searches.ts`: `POST`/`GET /v1/searches`, `DELETE /v1/searches/:id`
- `api/src/saas/follows.ts`: `/v1/follows` (list, create, delete, `:id/seen`) and `/v1/search-alerts` (list, create, patch, delete, `:id/seen`)
- `api/src/saas/push.ts`: `GET /v1/push/key`, `POST`/`DELETE /v1/push/subscribe`
- `api/src/saas/telegram.ts`: `GET`/`POST`/`DELETE /v1/telegram/link`, `POST /v1/telegram/test`, `POST /v1/telegram/webhook/:secret`
- `api/src/saas/referralLinks.ts`: `GET /v1/ref/:code`, `POST /v1/ref/:code/redeem`, `GET /v1/referrals/mine`, plus admin CRUD on `/v1/admin/referrals`
- `api/src/saas/autofillReports.ts`: `POST /v1/extension/field-reports`, `GET /v1/admin/autofill-reports`

**AI, matching and billing**

- `api/src/saas/ai.ts`: `POST /v1/ai/evaluate`, `/draft`, `/resume-import`, `/resume-structure`, `/resume-chat`, `/autofill-map`, `/draft-answer`, `/answer-form`, `/score-page`, `/match-evidence`, `/tailor`, `GET /v1/ai/usage`
- `api/src/saas/parseQuery.ts`: `POST /v1/ai/parse-query`
- `api/src/saas/matching.ts`: `POST /v1/matches/rank-all`, `GET /v1/matches/rank-all/status`, `GET /v1/matches`, `GET /v1/matches/candidates`, `POST /v1/matches/estimate`, `POST /v1/cron/match`, `POST /v1/cron/embed`
- `api/src/saas/alerts.ts`: `POST /v1/cron/alerts`
- `api/src/saas/digest.ts`: `POST /v1/cron/digest`, `GET`/`POST /v1/digest/unsubscribe`
- `api/src/saas/mail.ts`: `POST /v1/cron/welcome`, `POST /v1/cron/winback`, `GET /v1/email/assets/:file`, `GET`/`POST /v1/email/unsubscribe`, `POST /v1/email/webhook`
- `api/src/saas/billing.ts`: `POST /v1/billing/checkout`, `/change-plan`, `/confirm`, `/subscription/cancel`, `GET /v1/billing/invoices`, `GET /v1/billing/plans`, `POST /v1/billing/webhooks/razorpay`, `POST /v1/billing/reconcile`

**Admin** (all behind the admin proxy, section 3)

- `api/src/saas/admin.ts`: overview, users (list, detail, credits, pass, delete), jobs (detail, hide, unhide, delete), companies (hide, unhide), system, payments, `POST /v1/admin/run/:task`, audit
- `api/src/saas/adminAiCost.ts`, `adminCostSummary.ts`, `costSettings.ts`: AI cost reports and cost settings
- `api/src/saas/adminAnalytics.ts`: `/v1/admin/live`, `/activity-feed`, `/metrics/product`, `/visitors` (by country, region, city and source)
- `api/src/saas/adminApiMetrics.ts`: `/v1/admin/api-metrics`
- `api/src/saas/adminExtras.ts`: AI usage, per-user AI requests, growth, pass removal, CSV exports
- `api/src/saas/adminMail.ts`: email settings, preview, run, webhook rotate, test
- `api/src/saas/adminObs.ts`: errors, cron runs, Meilisearch sync status, retention, extension
- `api/src/saas/adminOps.ts`: reports, announcement (`GET /v1/announcement` is public), per-user activity, uploads and files

### 2.1 Self-host routes (`SELFHOST=1`)

`api/src/selfhost/index.ts` registers `GET /v1/session`, `POST /v1/selfhost/login`, `/v1/selfhost/status`, `/token` (+ `/token/rotate`), `/ai` (get, put, `/ai/test`, `/ai/bridge`), `/boards` (get, put, `/boards/presets`), `/crawl` (+ `/crawl/runs`), `/enrichment` (get, put, `/enrichment/run`), `PUT /v1/selfhost/schedule`, `POST /v1/selfhost/embeddings/test`; `api/src/selfhost/telemetry.ts` adds `POST /v1/telemetry/selfhost` (the weekly anonymous ping, received by the hosted API). See `api/docs/SELFHOST.md`.

## 3. Authentication

| Mechanism | How it is checked | Evidence |
| --- | --- | --- |
| Session cookie `ca_session` | Signed token, 30-day lifetime, refreshed on send | `api/src/saas/session.ts`, `api/src/saas/index.ts` |
| Extension bearer `Bearer cae_…` | Prefix check; with a bearer the cookie is ignored and the CSRF Origin check is skipped | `api/src/saas/session.ts` |
| `authenticate` decorator (a few public-data routes such as `POST /v1/jobs/report`) | `x-api-key` equals `NODE_API_KEY` or the load-test key; or a verified `x-node-token`; otherwise a JWT whose `ip` claim matches the hashed client IP; else 401 | `api/src/app.ts` |
| Reader JWT | `POST /v1/auth/session` verifies a Turnstile token with `TURNSTILE_SECRET` (and checks the Turnstile hostname is ours) and mints a JWT valid for 24 hours, bound to the issuing network by a hashed-IP `ip` claim; minting is limited to 20 per hour per client | `api/src/app.ts` |
| Admin proxy | `x-admin-proxy-token` compared (SHA-256, timing-safe) with `ADMIN_PROXY_TOKEN`; rejected if `cf-connecting-ip` is present or the peer is not a private address; email must be in `ADMIN_EMAILS`. The session cookie is not accepted on admin routes | `api/src/saas/session.ts`, `api/src/saas/admin.ts` |
| Cron token | `x-cron-token` equals `config.cronToken`; otherwise a 404 | `api/src/saas/matching.ts` |
| Provider webhooks | Own verification: Razorpay signature, Telegram secret in the path | `api/src/saas/billing.ts`, `api/src/saas/telegram.ts` |
| Self-host | Install token (`/data/token`) and optional `SELFHOST_PASSWORD`; loopback-only by default | `api/src/selfhost/index.ts`, `api/docs/SELFHOST.md` |

CSRF: state-changing methods need an allowlisted `Origin` and a JSON body; webhooks, cron routes and extension-bearer requests are exempt (`api/src/saas/index.ts`). Secrets are compared with `secretEquals` (`api/src/app.ts`).
Which route uses which mechanism beyond the examples above is not tabulated here [INFERRED: read each handler's `preValidation` or `requireUser` call].

## 4. Limits

| Limit | Value | Evidence |
| --- | --- | --- |
| Global per-client | `RATE_LIMIT_MAX` 300 per `RATE_LIMIT_WINDOW_SECS` 60; exempt: `/health`, webhooks, `/j/`, sitemaps | `api/src/config.ts`, `api/src/app.ts` |
| Per-route budgets | report 10/min, heartbeat 10/min, funnel 30/min, anon search 20/min, discover 30/min, autofill 30/min, session 20/h | `api/src/app.ts` |
| Per-account | search 30/min, detail 60/min; allowed when Redis is down | `api/src/app.ts` |
| Load shedding | in-flight above `SHED_MAX` (default 40; 80 with a session cookie) returns 503 `busy` with `Retry-After: 5`; `/health` and billing webhooks never shed | `api/src/config.ts`, `api/src/app.ts` |
| Load-test key | `x-api-key` equal to `LOADTEST_API_KEY` skips limits | `api/src/app.ts` |

Check the constants in those files before relying on the numbers; they are tuned per deployment.

## 5. Error shape

Errors return `{ "error": message, "code": snake_case, "request_id"? }`; `request_id` is added for 5xx. Non-own errors get a generic code and message, and 5xx are logged with the user when known (`api/src/saas/index.ts`). `SaasError(statusCode, code, message, retryAfter?)` is the thrown type (`api/src/saas/session.ts`).
Invalid JSON bodies return 400 `invalid_input`.
Search errors: `GET /v1/jobs` with free-text words or a sector filter returns 503 `{ "error": "Search is temporarily unavailable...", "code": "search_unavailable" }` with `Retry-After: 5` when Meilisearch is unset or fails for an India search (`api/src/app.ts`). Search request options: opt-in `facets=` (`workplace_type`, `seniority`, `job_category`, `employment_type`, `skills`, `sector`), uppercase `OR` (max 5) and a leading `title:` operator in `q`, and `ignored_params`/`ignored_values` in the response. Searches that exclude India fall back to Postgres full-text and add `search.note: "slower_outside_india"`.

## 6. Search configuration

Meilisearch settings in `api/src/config.ts` and `api/src/meili/config.ts`: `MEILI_URL` (empty disables search), `MEILI_KEY`, `MEILI_INDEX` (the index the sync writes; default `jobs`, hosted `jobs_in`). Also read by the code: `MEILI_SEARCH_INDEX`, `MEILI_WORLD_INDEX` (default `jobs`), `MEILI_SYNC_BATCH` (default 500). Behaviour is described in page 04c and flow 09-2.
