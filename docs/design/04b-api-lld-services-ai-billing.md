# 04b API LLD: Services, AI and Billing

- **Purpose**: low-level design of the `api/` service layer: accounts, Razorpay billing, the Gemini/Gemma AI pool, credit accounting, resumes, matching, feeds, email, Telegram, referrals, saved searches, node tokens, sync and admin telemetry.
- **Audience**: backend engineers.
- **Source files**: `api/src/saas/*`, `api/src/{latex-worker,feedSnapshots,retention,apiMetrics,cronRuns,warm}.ts`, `api/migrations/0014_saas_ai_usage.sql`, `api/migrations/0066_ai_request_details.sql`.

The service layer runs in one Fastify 5 process with background workers, state in Postgres 16 and Redis 7.
Sign-in codes go out through Resend (`api/src/saas/email.ts`); welcome, win-back and digest mail go through Brevo (`api/src/saas/mail.ts`).
AI calls run on a pool of Gemini keys with fallback chains, and every call reserves and may refund credits counted in quarters (0.25).
Billing is two one-time 30-day passes, Plus and Pro, through Razorpay.

> **Self-host mode.** With `SELFHOST=1` there are no accounts, billing, credits or Telegram. AI goes through `api/src/ai` (providers `gemini`, `openai_compat`, `anthropic`, `none`) instead of the key pool described in section 4. See `api/docs/SELFHOST.md` and `api/docs/AI_PROVIDERS.md`. This page describes the hosted deployment.

---

## 1. Service matrix

| Domain | Main files (`api/src/saas/` unless noted) | Tables | External calls |
| --- | --- | --- | --- |
| Accounts and session | `auth.ts`, `account.ts`, `session.ts`, `profile.ts` | `users`, `sessions`, `identities`, `user_profiles`, `email_codes` | OAuth providers, Resend |
| Billing | `billing.ts`, `razorpay.ts`, `pricing.ts` | `subscriptions`, `invoices`, `webhook_events`, `billing_prices` | Razorpay REST |
| AI layer | `ai.ts`, `gemini-pool.ts`, `pii-redact.ts` | `ai_requests` | Google Generative AI |
| Credits | `credits.ts`, `caps.ts` | `ai_credits_used`, `ai_bonus_credits` | none |
| Resume and typesetting | `resume.ts`, `latex.ts`, `tailor.ts`, `api/src/latex-worker.ts` | `base_resumes`, `tailored_resumes` | local `typst`, LaTeX worker (port 3100) |
| Search (Meilisearch) | `api/src/meili/{sync,search,mapper,filter}.ts`, `api/src/sector.ts`, admin view in `adminObs.ts` | `jobs`, `app_settings` (sync cursor key `meili_sync_cursor`) | Meilisearch (`MEILI_URL`) |
| Matching and vectors | `matching.ts`, `matchscore.ts`, `embed.ts`, `rank-build.ts`, `rank-store.ts` | `user_job_scores`, `user_rank_scores`, `job_embeddings` | Ollama, Gemini fallback |
| Feed | `feed.ts`, `api/src/feedSnapshots.ts`, `api/src/warm.ts` | `jobs`, snapshot tables | none (Redis L2 for the warm cache) |
| Digest and mail | `digest.ts`, `mail.ts` | `email_log`, `app_settings`, `users` | Brevo |
| Telegram | `telegram.ts`, `followAlerts.ts` | `telegram_links`, `telegram_alerts`, `followed_companies` | Telegram Bot API |
| Referrals | `referralLinks.ts` | `referrals`, `referral_links`, `ai_bonus_credits` | none |
| Saved searches | `searches.ts` | `saved_searches` | none |
| Node tokens | `nodeTokens.ts` | `node_tokens` | none |
| Sync | `sync.ts` | user data tables | none |
| Admin telemetry | `adminAiCost.ts`, `adminOps.ts`, `adminAnalytics.ts`, `adminObs.ts`, `adminMail.ts`, `api/src/apiMetrics.ts` | `ai_requests`, `error_log`, `cron_runs`, `product_events` | none |

Table names come from reading the modules; confirm columns on pages 08 to 08c [INFERRED] for tables not named there.

---

## 2. Accounts, authentication and deletion

`authRoutes(app)` in `api/src/saas/auth.ts` registers:

- `POST /v1/auth/email/start`: makes a code, stores its hash in `email_codes`, emails it via Resend.
- `POST /v1/auth/email/verify`: checks the code, issues a session, sets the cookie.
- `GET /v1/auth/oauth/:provider` and its `/callback`: OAuth code exchange (Google and GitHub are named in the rate-limit message).
- `POST /v1/auth/signout`, `GET /v1/auth/session`, `POST /v1/auth/extension-token` and `/refresh`.
- `POST /v1/auth/session` (in `api/src/app.ts`): Turnstile exchange; mints a 24-hour reader JWT bound to the caller's network.
- `DELETE /v1/account` and `GET /v1/account/export` (`api/src/saas/account.ts`): self-service deletion and data export. Deletion needs the session cookie (not an extension bearer), a body `{ confirm }` equal to the account email, is limited to 5 per hour, refuses admin accounts, and returns 204. There is no Google One-Tap route.

Other functions:

- `linkIdentity(provider, profile, email)`: finds a user by email or creates one and records the identity.
- `createSession` (`session.ts`): HTTP-only cookie, 30-day lifetime, refreshed on responses [INFERRED]; `getSessionPayload`, `readCookie` and `requireUser` live in the same file.
- `deleteAccount` (`auth.ts`): sets `users.deleted_at`, stores the email encrypted in `deleted_email`, rewrites `email` to `deleted+<id>@invalid`, cancels subscriptions via `cancelAllForUser` (`billing.ts`), purges sessions and tokens. Callers: `account.ts` (the user) and `admin.ts` (an operator).
- `purgeDeletedAccounts` (`auth.ts`): behind `/v1/cron/purge-deleted`; hard-deletes users whose `deleted_at` is older than `DELETED_KEEP_DAYS = 90`, stored files first.
- `pruneOnce` (`api/src/retention.ts`) prunes telemetry, not accounts.

Limits seen in code (`auth.ts`): sign-in codes 5 per address per hour, and per IP 5 per hour for non-human callers and 20 for human ones; verify 30 per hour per IP.

---

## 3. Billing and Razorpay

- `priceOf(plan, interval)` and `planCatalogue()` (`billing.ts`) read whole-rupee prices from config (`api/src/saas/pricing.ts`: `LIST_PRICE_*_PAISE`, `OFFER_PRICE_*_PAISE`); the sold plans are Plus and Pro, month. `billing_prices` is not read for checkout pricing.
- `beginCheckout` (`billing.ts`): a Razorpay Subscription for recurring, or an Order for `mode: 'once'`; inserts a `subscriptions` row with `status: 'created'`. The API default is subscription mode, but the web app always sends `once` (`web/src/pages/billing/Checkout.tsx`).
- `confirm` (`billing.ts`): verifies the payment or order signature (`razorpay.ts`), sets the state active and extends `current_period_end`.
- `razorpayWebhook` (`billing.ts`): verifies `x-razorpay-signature` over the raw bytes, de-duplicates through `webhook_events`, and handles subscription, payment, order and refund events.
- `reconcileSubscriptions` (`billing.ts`): polling correction against Razorpay (`POST /v1/billing/reconcile`).
- `cancelOtherSubscriptions` (`billing.ts`): one active paid subscription per user.

**Plans** (`api/src/saas/pricing.ts`, `api/src/saas/credits.ts`): Plus has `AI_CREDITS_PLUS` credits (default 200) and no instant alerts; Pro has `AI_CREDITS_PRO` (default 400) and instant alerts. Only `instant_alerts` is Pro-exclusive. A time-limited offer price applies unless `OFFER_ACTIVE === 'false'`. Legacy `basic` aliases to Pro. Current prices are read from `pricing.ts`; they are not repeated here.

The checkout rate limit and the exact Razorpay endpoint list are [INFERRED]; the signature and idempotency rules above are from code.

```mermaid
sequenceDiagram
    autonumber
    actor C as Browser
    participant A as API /v1/billing
    participant R as Razorpay
    participant D as Postgres
    C->>A: POST /v1/billing/checkout (plan, interval, mode)
    alt mode once
        A->>R: create order
        A->>D: insert subscriptions once=true status=created
    else mode subscription
        A->>R: create subscription
        A->>D: insert subscriptions once=false status=created
    end
    A-->>C: order or subscription id
    C->>R: pay in checkout modal
    par client confirm
        C->>A: POST /v1/billing/confirm (ids, signature)
        A->>D: status active, period end extended
    and webhook
        R->>A: POST /v1/billing/webhooks/razorpay
        A->>D: insert webhook_events, skip if duplicate
        A->>D: update subscriptions, insert invoices
    end
```

*Checkout, client confirmation and webhook run in parallel; the webhook de-duplicates by event id.*

```mermaid
stateDiagram-v2
    [*] --> created: beginCheckout
    created --> active: confirm or webhook
    created --> canceled: abandoned
    active --> active: renewal charged
    active --> past_due: payment pending or halted
    past_due --> active: charged after retry
    past_due --> canceled: cancelled by provider
    active --> canceled: cancel or refund
```

*Subscription status values as read from `billing.ts`; exact status strings [INFERRED].*

---

## 4. AI layer

- `geminiClient` (`ai.ts`): wraps model calls with PII redaction and restoration.
- `generateOnPool` (`gemini-pool.ts`): dispatches to `(key, model)` slots with fallback chains and cooldowns.
- `gate` (`ai.ts`): auth and plan entitlement (401 or 403). `meter` (`ai.ts`): reserves credits, calls the model, parses, refunds on failure or truncation, writes `ai_requests`.
- `redactPii` and `restorePii` (`pii-redact.ts`): tokenize names, emails, phones and URLs before text goes to Google.
- `modelCaps` (`gemini-pool.ts`): JSON mode, thinking budget and temperature support per model.

**Chains** (`DEFAULT_MODELS` and `DEFAULT_ANSWER_MODELS` in `gemini-pool.ts`):

1. Default `GEMINI_MODELS`: flash-lite models, in preference order. Used by evaluate, draft, tailor, resume import and structure.
2. Answer `GEMINI_MODELS_ANSWER`: Gemma models, then the default chain. Used by `draft-answer` and `autofill-map`. Gemma has no JSON mode, so `parseJson` and `completeObjects` scan braces (`ai.ts`).
3. Per-feature overrides `GEMINI_MODELS_<FEATURE>` (EVALUATE, DRAFT, TAILOR, IMPORT, AUTOFILL, ANSWER, CHAT).

Model names change often; read the constants rather than this page.

**Resilience**: slots are `(key, model)` pairs; a 429 cools a slot in Redis for `Retry-After` (default 20 s); after `MAX_429_STRIKES` (3) the slot is exhausted for an hour; an in-memory breaker (`gemini-pool.ts`) opens after `GEMINI_BREAKER_FAILS` (3) timeouts or 5xx within `GEMINI_BREAKER_WINDOW_MS`, for `GEMINI_BREAKER_COOLDOWN_MS` (120 s). Per-attempt timeouts are 25 s or 45 s and the whole call has a deadline `GEMINI_DEADLINE_MS` (85 s). The per-feature split of 25 and 45 s is [INFERRED].

```mermaid
sequenceDiagram
    autonumber
    actor C as Web or extension
    participant G as /v1/ai router
    participant K as credits.ts
    participant X as pii-redact.ts
    participant P as gemini-pool.ts
    participant M as Google AI
    participant D as Postgres
    C->>G: POST /v1/ai/evaluate
    G->>G: gate: auth and entitlement
    G->>K: reserve quarters
    alt out of credits
        K-->>G: null
        G-->>C: 402 out_of_credits
    else reserved
        G->>X: redactPii
        G->>P: generateOnPool
        P->>M: generateContent on primary slot
        opt 429 or 5xx
            P->>M: fallback slot
        end
        M-->>P: text and usage
        P-->>G: result
        G->>X: restorePii
        G->>D: insert ai_requests
        G-->>C: 200 results
    end
```

*Gate, reserve, redact, pool call with fallback, restore, log.*

---

## 5. Credits

- `creditWeights()` (`credits.ts`): evaluate 0.5, `evaluate_bulk` 2.0 flat (2 to 20 jobs), draft 0.5, tailor 1.0, `resume_import` 0.5, answer 0.25. Overridable by `AI_CREDIT_WEIGHTS` (JSON merged over the defaults).
- `planCredits(plan)` (`credits.ts`): free 10 (`AI_CREDITS_FREE`), plus 200, pro 400, basic 400 (legacy).
- `reserve` (`credits.ts`): one transaction with `SELECT ... FOR UPDATE`; spends the monthly allowance first, then unexpired bonus credits by earliest expiry. `refund` returns them.
- `aiPaused` (`caps.ts`): pauses AI when the day's estimated cost reaches `AI_DAILY_BUDGET_USD` (default 10); then only paid users continue.
- Tables: `ai_credits_used` keyed `(user_id, period_start)` with `quarters`; `ai_bonus_credits` with `quarters`, `used_quarters`, `reason`, `expires_at`.

`ai_requests` (migrations `0014_saas_ai_usage.sql`, `0066_ai_request_details.sql`) records user, feature, model, credits and `credits_q`, token counts including thought tokens, `cost_usd` (computed in `api/src/saas/aiPricing.ts`), status, latency, attempts, `models_tried` and `error_code`. Full columns: page 08.

---

## 6. Resumes, LaTeX and Typst

- `renderResume` (`resume.ts`, `resume-typst.ts`): Typst (`TYPST_BIN`, default `typst`) with templates `classic`, `modern`, `compact`, `india`; user text is data, not markup.
- `applyLatex` (`latex.ts`): splices rewritten units into an uploaded `.tex`.
- `latex-worker` (`api/src/latex-worker.ts`): port 3100, runs `pdflatex` in an isolated container with no network; the compile timeout is 20 s (`latex.ts`).
- `applyPlan` (`tailor.ts`): applies and validates tailoring edits so roles and metrics are not invented; generation is in `ai.ts`.
- Tables: `base_resumes`, `tailored_resumes`.

---

## 7. Matching and embeddings

- `matchScore` (`matchscore.ts`): skills up to 60 points, 6 points per year under the requirement (`EXP_UNDER`), a seniority penalty up to 25, an embedding bonus up to 10, then `spread()` compression. Detail: page 04c.
- `embedText` (`embed.ts`): 768-dimension vectors; the default is Ollama `nomic-embed-text`, Gemini when `EMBED_FALLBACK=gemini`.
- `diversify` (`diversify.ts`): caps per-company results, default 2.
- `runEmbeddingLocked` (`matching.ts`): periodic embedding of new jobs under an advisory lock. The alerts and match crons give their keyword pools a 60 s background timeout, and embed and alerts answer "DB busy" instead of a 500 on a statement timeout.
- Stored ranking depth by plan: 1,000, 5,000, then up to `RANK_STORE_MAX` (default 10000) (`api/src/saas/rank-store.ts`).

---

## 8. Search (Meilisearch)

Free-text and sector search in `GET /v1/jobs` run on Meilisearch, not Postgres, for India (see ADR-023 in page 11 for why the old SQL text search was replaced).

- **Indexes**: `jobs_in` is the live, synced index and holds India only (`IN_SCOPE_SQL` in `api/src/meili/sync.ts`); `jobs` is the old full index, frozen and no longer synced, used for searches whose `countries` filter excludes India (`MEILI_WORLD_INDEX`). If that world search throws, the API runs Postgres full-text on `jobs.search_tsv` and sets `search.note = "slower_outside_india"` (`api/src/app.ts`). An India search never falls back to Postgres.
- **Down or unset**: text or sector search with `MEILI_URL` empty, or an India search that fails, returns 503 `search_unavailable` with `Retry-After: 5`. A request with no words and no sector (the plain feed) still reads Postgres.
- **Sync**: `startMeiliSync` (`api/src/meili/sync.ts`) runs a minute-level incremental sync with a keyset cursor on `(updated_at, id)`, drains a backlog back to back while batches are full, skips a run while the Meilisearch task queue holds 2 or more tasks (`MAX_ENQUEUED_TASKS`), and reconciles nightly at 04:00 UTC to remove documents for jobs that are gone or hidden. Locks 727282 and 727283. Batch size `MEILI_SYNC_BATCH` (default 500). The cursor is kept in Redis and in `app_settings` key `meili_sync_cursor`.
- **Documents**: searchable `title, skills, company, desc`; sortable `posted`; `searchCutoffMs` 1500; at most 5,000 total hits. Sectors (banking, insurance, pharma, defence, healthcare, education, government) are tagged by `api/src/sector.ts` into the index and exposed as a filter, facets and `GET /v1/stats/sectors/:category`.
- **Admin**: `GET /v1/admin/meili` (`adminObs.ts`) reports the live Postgres count, lag, pending changes, drift, queue and recent sync runs.
- Further detail: `api/docs/MEILISEARCH.md`. The `recent` sort uses `created_at`.

---

## 8b. Feed

- `feedRoutes` (`feed.ts`): `GET /v1/feed/jobs`, cursor pagination; needs `x-node-token`.
- `refreshKey` and `refreshFeedSnapshots` (`api/src/feedSnapshots.ts`): recompute the top 2,000 postings per `country|workplace|days|city` key.
- Warm cache (`api/src/warm.ts`): the default feed, companies, countries and sitemap shards are served stale-while-revalidate, with a shared Redis L2 and cross-replica single-flight. The worldwide default feed is edge-cacheable, and sitemap shard XML is kept warm so crawlers get a fast 200. Exact TTLs: see `warm.ts`.

---

## 9. Email and lifecycle

- `runDigest(log, weekday)` (`digest.ts`): top matches for eligible users; `unsubscribeToken`: an HMAC-SHA256 one-click token.
- `runLifecycle` (`mail.ts`): welcome and pass-expiry mail; `runWinback`: win-back mail. Both need `BREVO_API_KEY` or send nothing.
- `adminMailRoutes` (`adminMail.ts`): settings, preview, run, webhook rotate and test. Every send is a row in `email_log`.

## 10. Telegram

- `sendInstantAlerts`, `sendFollowAlerts` and `telegramRoutes` (connect, status, disconnect) in `telegram.ts`.
- Limits: 10 instant alerts per hour and 30 per user per day (`underLimits`).
- `POST /v1/cron/alerts` (`alerts.ts`) is called by a scheduler in the hosted deployment's private tooling; the route needs `x-cron-token`.

## 11. Referrals, saved searches, node tokens

- Referrals: `ensureUserLink` and `referralLinkRoutes` (`referralLinks.ts`; API paths `/v1/ref/:code` and `/v1/ref/:code/redeem`). The link shown to users is `/invite/CODE` on the web app; the older `/r/CODE` path still works. Give 20 and get 20 credits; the inviter is capped by `REFERRAL_INVITER_CAP_CREDITS`; self-referral is rejected by IP-hash match.
- Saved searches: `searchRoutes` and `paramProblem` (`searches.ts`); a limit of 20 per user [INFERRED].
- Node tokens: `nodeTokenRoutes` and `verifyNodeToken` (`nodeTokens.ts`). Only the `cant_` kind exists; there is no `mcp_` or `ext_` prefix. Extension bearer tokens are separate (`cae_`, `auth.ts`).

## 12. Sync

- `saveItems` (`sync.ts`): pipeline items; `syncRoutes`: drafts, answers, profile details. Caps are in page 01 section 6.

## 13. Admin telemetry

- `adminAiCostRoutes`, `adminCostSummaryRoutes`, `adminOpsRoutes` (the activity feed also has an `email` type from `email_log` sends with opened and clicked), `adminAnalyticsRoutes` (live, activity feed, product metrics, `GET /v1/admin/visitors`) and `adminObsRoutes` (errors, cron runs, Meilisearch, retention, extension).
- `recordResponse` (`api/src/apiMetrics.ts`): response latencies into Redis sliding counters. `recordCron` (`api/src/cronRuns.ts`): wraps scheduled jobs and writes `cron_runs`.
