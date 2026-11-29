# 09 End-to-End Flows

- **Purpose**: ten end-to-end flows and two state machines, each with a sequence diagram and a step table that names the source file behind every step.
- **Audience**: backend engineers debugging or extending the system.
- **Source files**: `api/src/{app,quota,feedSnapshots,jobStats}.ts`, `api/src/meili/sync.ts`, `api/src/saas/*.ts`, `seeder/{runner.py,database/*.py,extractor/*.py,fetcher/jd_fetcher.py}`, `web/src/{App.tsx,lib/*,pages/billing/Checkout.tsx,components/RankAllControl.tsx}`, `extension/{entrypoints/background.ts,src/lib/*,src/components/FitCard.tsx}`.

Jobs flow from employer boards through the seeder directly into Postgres, and the API serves them with per-caller rate limits and quotas. AI calls reserve credits first and refund on failure. Billing is one-time passes confirmed by both the browser and a webhook, with a daily reconcile. Line numbers are left out on purpose, since they go stale; grep the function or constant named in each row. Where a detail was not re-checked against the code it is marked `[INFERRED]`.

> **Self-host mode.** Flows 3, 5, 7 and 9 describe the hosted service only. With `SELFHOST=1` the API does not mount `/v1/auth/*` (except `GET /v1/auth/session`), billing, referrals, admin or cron routes, and there is no sign-in, billing or alert delivery. Flow 1 is replaced by the self-host crawler (`CRAWLER_MODE=selfhost`, `seeder/selfhost_runner.py`). See `api/docs/SELFHOST.md` and `docs/ARCHITECTURE.md`.

---

## State machines

### S1. Seeding batch rotation

The company boards are split into four batches. A scheduled run fires every two hours and `(hour // 2) % 4` picks the batch, so one full rotation takes about eight hours. The scheduler itself (a timer on the host) lives in private ops tooling; the seeder only needs to be started with a batch selection.

```mermaid
stateDiagram-v2
    [*] --> Idle: scheduled tick, every 2h
    Idle --> SlotResolution: run takes an exclusive lock
    SlotResolution --> BatchA: slot 0
    SlotResolution --> BatchB: slot 1
    SlotResolution --> BatchC: slot 2
    SlotResolution --> BatchD: slot 3
    BatchA --> Execution
    BatchB --> Execution
    BatchC --> Execution
    BatchD --> Execution
    Execution --> Idle: release lock, wait for next tick
```

*Two-hour ticks select one of four batches; the lock is released when the run ends.*

Inside `Execution` the order is: fingerprint top-up, board sync, partition, long-tail top-up, sharded listing pulls, retry on failure, merge, enrichment. Page 06 describes the seeder stages.

### S2. Account lifecycle and deletion

An account goes from signed-in to soft-deleted, then is purged after `DELETED_KEEP_DAYS = 90` (`api/src/saas/auth.ts`). Two routes start it: the admin one (`api/src/saas/admin.ts`) and the user's own `DELETE /v1/account` (`api/src/saas/account.ts`). The body must carry the account's own email as `confirm`, the route is rate limited to 5 per hour (wrong confirmations count), admin accounts are refused with 403, and it runs the same `deleteAccount()`, writes an `admin_audit` row `self_delete_account`, clears the session cookie and answers 204. `GET /v1/account/export` (also 5 per hour) returns the user's data as a download. Both are used by the web Account page.

```mermaid
stateDiagram-v2
    [*] --> Anonymous
    Anonymous --> Authenticated: email code verified or OAuth callback
    Authenticated --> DeletionGrace: DELETE /v1/account (self) or admin deleteAccount
    state DeletionGrace {
        [*] --> Revoke: cancel subscriptions, delete sessions
        Revoke --> Anonymize: email replaced with placeholder
        Anonymize --> Quarantine: deleted_at set, 90 days
    }
    DeletionGrace --> HardPurge: POST /v1/cron/purge-deleted after 90 days
    state HardPurge {
        [*] --> DeleteFiles: deleteUserFiles
        DeleteFiles --> CascadeDelete: DELETE FROM users
    }
    HardPurge --> [*]
```

*Soft delete revokes access at once; a daily cron purges after 90 days.*

Plan changes (free, paid pass, expired) are covered in Flow 5 and page 04b.

---

## Flow 1: seed, store, serve, display

```mermaid
sequenceDiagram
    autonumber
    participant Timer as batch scheduler
    participant Seeder as seeder runner
    participant ATS as employer ATS
    participant Enr as enricher
    participant Gem as Gemini
    participant PG as Postgres
    participant API as API
    participant Web as web app
    Timer->>Seeder: start a batch
    Seeder->>ATS: fetch listings, in shards
    ATS-->>Seeder: postings
    Seeder->>Seeder: India gate and dedupe
    Seeder->>ATS: fetch descriptions
    Seeder->>Enr: stage in local SQLite as fetched
    Enr->>Gem: batch enrich, 8 jobs per batch
    Gem-->>Enr: structured fields
    Enr->>PG: upsert_jobs
    Web->>API: GET /v1/jobs
    API->>PG: query active jobs
    PG-->>API: rows
    API-->>Web: JSON
```

*From employer board to rendered job row; the seeder writes straight to Postgres, there is no ingest route.*

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Schedule | private ops tooling | a timer starts a batch every 2 hours; the slot is `(hour//2)%4` |
| 2 | Discovery | `seeder/runner.py` | `discovery_worker` crawls company boards |
| 3 | Geo filter | `seeder/database/geo.py` | `india_gate()` |
| 4 | Detail fetch | `seeder/fetcher/jd_fetcher.py` | `fetch_jd_two_tier`: rules, fast HTTP, browser fallback |
| 5 | AI batches | `seeder/runner.py` | `batch_enrich_worker()` groups of 8 |
| 6 | Gemini call | `seeder/extractor/ai_extractor.py` | `extract_batch_metadata_async()` through the slot pool |
| 7 | Authoritative facts | `seeder/extractor/site_facts.py` | JSON-LD overrides AI output for salary, title and location |
| 8 | Upsert | `seeder/database/pg.py` | `upsert_jobs()` |
| 9 | Search vector | `api/migrations/0020_jobs_search_tsv_trigger.sql` | trigger `jobs_before_write` builds `search_tsv` |
| 10 | Column promotion | `api/migrations/0030_promoted_job_columns.sql` | trigger `jobs_promote_cols` |
| 11 | Serve | `api/src/app.ts` | `GET /v1/jobs` |
| 12 | Render | `web/src/App.tsx` | `JobRow` and `ReadingPane` |

**Failures**

- ATS errors: a failed listing pull is retried through other network exits before the board is given up; the exit policy is deployment-specific and lives in private ops tooling.
- Gemini 429: the slot pool cools the key and leases another. A row failing extraction is retried up to `MAX_ENRICH_ATTEMPTS` (3, `seeder/database/db.py`) before status `failed`.
- Write errors: batches run in a transaction, so a failed batch rolls back.

---

## Flow 2: job search with rate limits and cache

```mermaid
sequenceDiagram
    autonumber
    participant C as Web client
    participant E as CDN edge
    participant A as API
    participant R as Redis
    participant M as Meilisearch
    participant D as Postgres
    C->>E: GET /v1/jobs?q=engineer&country=IN
    E->>A: forward with the client IP header
    A->>A: authenticate: reader JWT or session
    A->>R: per-principal rate bucket
    alt over limit
        A-->>C: 429 rate_limited
    else within limit
        A->>A: warm cache (country-only feeds and searches)
        alt cache miss
            alt country is India
                A->>M: search index jobs_in
                alt Meilisearch down or MEILI_URL unset
                    A-->>C: 503 search_unavailable, Retry-After 5
                end
            else other country
                A->>M: search frozen index jobs
                alt that search throws
                    A->>D: search_tsv full-text fallback
                    Note over A,D: response note slower_outside_india
                end
            end
            A->>D: hydrate rows by id and chargeQuota
        end
        A-->>C: 200 jobs
    end
```

*Authenticate, rate-limit, cache, then Meilisearch; India searches never fall back to Postgres, other countries do. Whether row hydration reads Postgres after the Meilisearch hit is `[INFERRED]`.*

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Edge rule | CDN configuration (private ops tooling) | one rate rule at the edge |
| 2 | Headers | `api/src/app.ts` | the client-IP header set by the CDN is trusted only when configured |
| 3 | Route | `api/src/app.ts` | `GET /v1/jobs`, `preValidation: [authenticate]` |
| 4 | Reader JWT | `web/src/lib/api.ts` | `indexFetch` sends the Turnstile-minted token |
| 5 | Principal | `api/src/quota.ts` | `principalFor()`: anon, free, pro, node |
| 6 | User budget | `api/src/app.ts` | `userRateLimited()` |
| 7 | Anon limit | `api/src/app.ts` | `anonSearch`: 20 per 60 s |
| 8 | Depth guard | `api/src/app.ts` | offset plus limit capped by `FILTERED_SEARCH_DEPTH` (10,000), `BROAD_SEARCH_DEPTH` or `MAX_SEARCH_DEPTH` |
| 9 | Feed cache | `api/src/app.ts`, `api/src/feedSnapshots.ts` | default-order feeds come from snapshots; country-only searches go through `warmCached` (in-process cache, TTL `[UNKNOWN]`) |
| 10 | Query | `api/src/app.ts` | `searchJobRows()` then `meiliSearchJobs()`; world index name from `MEILI_WORLD_INDEX` (default `jobs`) |
| 11 | Charge | `api/src/quota.ts` | `chargeQuota()` into `daily_quotas` |
| 12 | Response | `api/src/app.ts` | `Cache-Control: private, max-age=300` when a country is implied |

**Failures**

- Expired reader token: 401. `indexFetch` clears the token, runs the bot check and retries once (`web/src/lib/api.ts`). The reader JWT lives 24 hours and is bound to the client network; 7 days is the lifetime of the extension token `cae_`, not the reader token.
- Search engine unavailable: `MEILI_URL` unset or an India search failing returns 503 `search_unavailable` with `Retry-After: 5`. A failing world (non-India) search falls back to Postgres `search_tsv` and sets `note: slower_outside_india`.
- Index freshness: `jobs_in` is kept in step by a minute-interval incremental sync (keyset cursor on `updated_at` and id, skips when 2 or more tasks are queued) plus a nightly reconcile at 04:00 UTC (`api/src/meili/sync.ts`, advisory locks 727282 and 727283). The world index `jobs` is frozen and not synced.
- Slow Postgres fallback query: each retrieval statement may run for the search budget, then the search answers with what it has. `DB_STATEMENT_TIMEOUT_MS` defaults to 10,000 ms (`api/src/config.ts`).
- Search extras: the same route accepts opt-in `facets=` (first page of a Meilisearch search only), uppercase `OR` (max 5) and a leading `title:` in `q`, and reports `ignored_params` and `ignored_values` (with `did_you_mean`) in the response. `GET /v1/jobs/:id/stats` returns 30-day views and applies, `null` under 5 (`api/src/jobStats.ts`).
- Free-tier cap: the response carries `capped: true`; the exact row cap is `[INFERRED]`, read it from `api/src/app.ts`.

---

## Flow 3: sign-in and session

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant W as Web app
    participant A as API /v1/auth
    participant R as Redis
    participant M as Mail provider
    participant D as Postgres
    B->>W: enter email
    W->>A: POST /v1/auth/email/start
    A->>R: per-email and per-IP limits
    A->>D: store code hash in email_codes
    A->>M: sendSignInCode
    M-->>B: 6-digit code
    B->>W: enter code
    W->>A: POST /v1/auth/email/verify
    A->>D: check hash and attempts
    A->>D: delete used code
    A->>D: find or create user
    A->>D: insert session, id is sha256 of token
    A-->>W: Set-Cookie ca_session
    W->>A: POST /v1/auth/extension-token
    A-->>W: token cae_..., expiresAt
    W->>B: set_hosted_token to extension
    W->>A: POST /v1/auth/signout
    A->>D: delete session
```

*Email code sign-in, session cookie, extension token mint and sign-out.*

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Start | `api/src/saas/auth.ts` | `POST /v1/auth/email/start` |
| 2 | Limits | `api/src/saas/auth.ts` | per-email and daily caps in Redis (exact numbers `[INFERRED]`) |
| 3 | Store | `api/src/saas/auth.ts` | hash into `email_codes`; old codes pruned after 24 h |
| 4 | Send | `api/src/saas/auth.ts`, `api/src/saas/email.ts` | `sendSignInCode()` through the configured mail provider |
| 5 | Verify | `api/src/saas/auth.ts` | `POST /v1/auth/email/verify` |
| 6 | Lockout | `api/src/saas/auth.ts` | attempts counted in `email_codes`; code deleted after too many tries |
| 7 | User | `api/src/saas/auth.ts` | find or create |
| 8 | Session | `api/src/saas/session.ts` | `createSession()` stores the hash |
| 9 | Cookie | `api/src/saas/session.ts` | cookie name `ca_session` (`SESSION_COOKIE`), 30-day life (`SESSION_SECS`); there is no `__Host-` prefix. Cookie flags are set in `setCookie` and were not re-read `[INFERRED]` |
| 10 | OAuth start | `api/src/saas/auth.ts` | `GET /v1/auth/oauth/:provider`, PKCE |
| 11 | OAuth callback | `api/src/saas/auth.ts` | links `user_identities` |
| 12 | Extension token | `api/src/saas/auth.ts` | `POST /v1/auth/extension-token`; prefix `cae_` (`api/src/saas/session.ts`) |
| 13 | Bridge push | `web/src/lib/extensionBridge.ts` | `set_hosted_token` |
| 14 | Sign-out | `api/src/saas/auth.ts` | `POST /v1/auth/signout` |

**Failures**

- Mail provider error: the start route answers 502 `upstream` `[INFERRED]`.
- OAuth state mismatch redirects to `/auth?error=state_mismatch`.
- Soft-deleted users are rejected at session lookup (`api/src/saas/session.ts`).

---

## Flow 4: AI call with credits and fallback

```mermaid
sequenceDiagram
    autonumber
    participant W as Web
    participant A as API /v1/ai
    participant Cr as credits.ts
    participant Ca as caps.ts
    participant Rd as pii-redact.ts
    participant P as gemini-pool.ts
    participant G as Gemini
    participant D as Postgres
    W->>A: POST /v1/ai/evaluate
    A->>A: requireUser, entitlements
    A->>Ca: blockedByCaps
    A->>Cr: reserve quarters
    alt insufficient
        A-->>W: 402 out_of_credits
    else reserved
        A->>Rd: redactPii
        A->>P: generateOnPool
        P->>G: generateContent
        alt 429 or 5xx
            P->>P: cool slot, try next key or model
        end
        P-->>A: response and tokens
        A->>Rd: restorePii
        A->>D: insert ai_requests
        A-->>W: 200 score and verdict
    end
```

*Credits are reserved before the model call and refunded if it fails.*

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Route | `api/src/saas/ai.ts` | `POST /v1/ai/evaluate` |
| 2 | Entitlement | `api/src/saas/credits.ts` | `entitlementsFor()` |
| 3 | Spend caps | `api/src/saas/caps.ts` | `blockedByCaps()` |
| 4 | Weight | `api/src/saas/credits.ts` | `creditWeights()`: evaluate is 0.5 credit (2 quarters) |
| 5 | Reserve | `api/src/saas/credits.ts` | `reserve()` takes monthly then bonus quarters |
| 6 | Redact | `api/src/saas/pii-redact.ts` | names, emails and phones become placeholders |
| 7 | Pool | `api/src/saas/gemini-pool.ts` | `generateOnPool()` |
| 8 | Model chain | `api/src/saas/gemini-pool.ts` | preferred model then fallback; model names are in the file |
| 9 | Cooldown | `api/src/saas/gemini-pool.ts` | a 429 cools the slot in Redis |
| 10 | Restore | `api/src/saas/pii-redact.ts` | placeholders back to real values |
| 11 | Ledger | `api/src/saas/ai.ts` | content-free row in `ai_requests` |
| 12 | Refund | `api/src/saas/credits.ts` | `refund()` on failure |

The strike count and exhaustion window for a failing slot are in `api/src/saas/gemini-pool.ts` and not repeated here; page 04b describes the pool.

**Failures**

- All slots cooling: `AiUnavailable`, credit refunded, HTTP 503 `ai_unavailable`.
- Bad LaTeX from a tailor edit: the code falls back to the base resume and refunds (`api/src/saas/tailor.ts`).

---

## Flow 5: billing, webhook and reconcile

The web always sends mode `once` (`web/src/pages/billing/Checkout.tsx`); the API defaults to `subscription` when mode is omitted (`api/src/saas/billing.ts`).

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant W as Checkout.tsx
    participant A as API /v1/billing
    participant Z as Razorpay
    participant D as Postgres
    B->>W: choose plan
    W->>A: POST /v1/billing/checkout mode once
    A->>Z: create order
    Z-->>A: order id and key id
    A->>D: insert subscriptions status created
    A-->>W: checkout parameters
    W->>Z: open checkout
    B->>Z: pay
    par client path
        Z-->>W: payment ids and signature
        W->>A: POST /v1/billing/confirm
        A->>Z: fetch payment
        A->>D: grantOnce, subscription active
        A->>D: insert invoice
    and webhook path
        Z->>A: POST /v1/billing/webhooks/razorpay
        A->>A: verify HMAC signature
        A->>D: insert webhook_events, on conflict do nothing
        A->>D: grantOnce if first arrival
    end
    Note over A,D: daily POST /v1/billing/reconcile
    A->>Z: fetch subscription state
    A->>D: fix drifted rows
```

*Client confirm and webhook race safely; the daily reconcile repairs anything missed.*

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Checkout call | `web/src/pages/billing/Checkout.tsx` | `POST /v1/billing/checkout` |
| 2 | Create order | `api/src/saas/billing.ts` | order for `once`, subscription otherwise |
| 3 | Pending row | `api/src/saas/billing.ts` | `subscriptions.status = 'created'` |
| 4 | Pay | `web/src/pages/billing/Checkout.tsx` | loads Razorpay `checkout.js` |
| 5 | Confirm | `api/src/saas/billing.ts` | `POST /v1/billing/confirm` |
| 6 | Verify | `api/src/saas/billing.ts` | fetches the payment from Razorpay |
| 7 | Activate | `api/src/saas/billing.ts` | `grantOnce()` |
| 8 | Webhook | `api/src/saas/billing.ts` | `POST /v1/billing/webhooks/razorpay` on the raw-body plugin |
| 9 | Signature | `api/src/saas/razorpay.ts` | HMAC-SHA256 on the raw body |
| 10 | Dedupe | `api/src/saas/billing.ts` | `webhook_events` insert |
| 11 | One active | `api/src/saas/billing.ts` | `cancelOtherSubscriptions()` |
| 12 | Invoice | `api/src/saas/billing.ts` | row in `invoices` |
| 13 | Reconcile | `api/src/saas/billing.ts` | `POST /v1/billing/reconcile`, called once a day by the operator's scheduler |

**Failures**

- Lost webhook: confirm activates the pass; otherwise reconcile fixes drift.
- Bad signature: HTTP 400 before parsing.
- Account deleted with a live subscription: cancellation is attempted. If Razorpay is unreachable the row keeps `user_id = NULL` and reconcile cancels it later (`api/src/saas/auth.ts`).

---

## Flow 6: extension scan, fit score, autofill, save

See page 05b for the full extension design. The sequence below follows one job page.

```mermaid
sequenceDiagram
    autonumber
    participant P as ATS page
    participant C as Content script
    participant S as Side panel FitCard
    participant B as Background
    participant A as API
    participant St as chrome.storage.local
    S->>B: scanJob
    B->>C: EXTRACT_JOB_DETAILS to all frames
    C-->>B: title, employer, location, text
    B-->>S: job context
    S->>A: POST /v1/ai/score-page check true
    alt cached
        A-->>S: score and verdict
    else not cached
        S->>A: POST /v1/ai/score-page check false, 0.5 credit
        A-->>S: score, verdict, gaps
    end
    S->>C: autofill
    C->>C: platform rules
    C->>St: profile and saved answers
    C->>A: POST /v1/ai/autofill-map
    C->>C: attach resume file
    C->>A: POST /v1/ai/answer-form
    P->>C: user submits
    C->>B: APPLICATION_SUBMITTED
    B->>St: store application as APPLIED
```

*Scan, cached or paid fit score, layered autofill, and local tracking of the submission.*

The extension does not call `PUT /v1/pipeline/:id`. Saved and submitted applications stay in `chrome.storage.local` (`extension/src/lib/backend.ts`); the route exists on the API for web sync (`api/src/saas/sync.ts`). On the web side every pipeline, details and draft write goes through a per-key sync queue (`web/src/lib/syncQueue.ts`): writes for one key run in order, failures retry with backoff, and a refresh from the account is held back while anything is unsaved. A job deleted in the extension is deleted from the account too (`web/src/lib/profileStorage.ts`).

> **Modes.** The flow above is the cloud mode. In local and bring-your-own-key modes the AI calls go to the local API or straight to the user's own provider; see page 05b.

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Scan | `extension/src/lib/jobscan.ts` | `scanJob()` over all frames |
| 2 | Merge | `extension/src/lib/jobscan.ts` | `mergeJobs()` |
| 3 | Platform | `extension/src/lib/autofill/platform.ts` | `detectPlatform()` |
| 4 | Cached score | `extension/src/components/FitCard.tsx` | `check=true`, free |
| 5 | Paid score | `extension/src/components/FitCard.tsx` | `check=false`, 0.5 credit |
| 6 | Coordinator | `extension/src/lib/autofill/index.ts` | autofill run |
| 7 | Rules | `extension/src/lib/autofill/index.ts` | standard fields |
| 8 | Saved answers | `extension/src/lib/autofill/index.ts` | `careeragent_answers` |
| 9 | AI map | `extension/src/lib/autofill/index.ts` | `/v1/ai/autofill-map` |
| 10 | Sensitive guard | `extension/src/lib/autofill/index.ts` | EEO, SSN, PAN and consent fields are kept out of AI calls |
| 11 | Resume | `extension/src/lib/autofill/extras.ts` | `attachResume()` |
| 12 | Open questions | `extension/src/lib/autofill/index.ts` | `/v1/ai/answer-form` |
| 13 | Field reports | `extension/src/lib/autofill/fieldreport.ts` | opt-in `/v1/extension/field-reports` |
| 14 | Submit watch | `extension/src/lib/submit-watch.ts` | `initSubmitWatch()` |
| 15 | Record | `extension/entrypoints/background.ts` | `APPLICATION_SUBMITTED` |

**Failures**

- Cross-origin iframes: content scripts run in all frames (`extension/src/lib/jobscan.ts`).
- AI mapping failure: the field is left empty and the rest continues.
- 401 from the API: the extension drops to a reconnect state (`extension/entrypoints/background.ts`).

---

## Flow 7: alerts and digests

```mermaid
sequenceDiagram
    autonumber
    participant S as scheduler (operator's choice)
    participant AC as POST /v1/cron/alerts
    participant DC as POST /v1/cron/digest
    participant M as matching.ts stage1
    participant D as Postgres
    participant T as Telegram
    participant Pu as Web Push
    participant Ma as email.ts sendEmail
    S->>AC: alerts pass
    AC->>D: users with telegram_instant or push_enabled
    loop each user
        AC->>M: stage1 candidates
        AC->>AC: skip if plan lacks instant_alerts
        AC->>D: jobs since last_alert_at above min score
        opt Telegram
            AC->>T: sendInstantAlerts
        end
        opt Push
            AC->>Pu: pushToUser
        end
        AC->>D: set last_alert_at
    end
    S->>DC: daily digest pass
    DC->>D: users due for digest
    loop up to DIGEST_DAILY_LIMIT
        DC->>D: unemailed user_job_scores, limit 15
        DC->>Ma: sendEmail with unsubscribe header
        DC->>D: set emailed_at and last_digest_at
    end
```

*Instant alerts for entitled users and a daily digest capped per run.*

Both routes are plain `POST /v1/cron/*` endpoints guarded by a cron secret; the API has no built-in scheduler, so whatever the operator runs (a timer, a CI schedule) calls them. How often the hosted service calls the alerts route is not documented here `[UNKNOWN]`; the digest is a daily call.

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Trigger | `api/src/saas/alerts.ts` | `POST /v1/cron/alerts` |
| 2 | Lock | `api/src/saas/alerts.ts` | advisory lock `ALERTS_LOCK = 727278` |
| 3 | Candidates | `api/src/saas/alerts.ts` | profiles with `telegram_instant` or `push_enabled` |
| 4 | Entitlement | `api/src/saas/alerts.ts` | skips plans without `instant_alerts` |
| 5 | Stage 1 | `api/src/saas/alerts.ts` | no LLM call |
| 6 | Freshness | `api/src/saas/alerts.ts` | since `last_alert_at`, above `min_score` |
| 7 | Telegram | `api/src/saas/telegram.ts` | `sendInstantAlerts()` |
| 8 | Push | `api/src/saas/push.ts` | `pushToUser()` |
| 9 | Stamp | `api/src/saas/alerts.ts` | `last_alert_at` |
| 10 | Digest route | `api/src/saas/digest.ts` | `POST /v1/cron/digest`, `DIGEST_LOCK = 727277` |
| 11 | Eligibility | `api/src/saas/digest.ts` | daily, or weekly on Monday UTC |
| 12 | Rows | `api/src/saas/digest.ts` | up to 15 unemailed scores |
| 13 | Unsubscribe | `api/src/saas/digest.ts` | HMAC one-click token |
| 14 | Send | `api/src/saas/digest.ts`, `api/src/saas/email.ts` | `sendEmail`, provider chosen by `EMAIL_PROVIDER` |
| 15 | Flag | `api/src/saas/digest.ts` | selects `emailed_at IS NULL`, then sets it |

**Failures**

- Blocked Telegram bot: the link gets `blocked_at` set and is skipped until relinked (`api/src/saas/telegram.ts`).
- Expired push endpoint (HTTP 410): the subscription row is deleted (`api/src/saas/push.ts`).
- Digest volume: `DIGEST_DAILY_LIMIT`, default 50 (`api/src/saas/digest.ts`); users never digested sort first.

---

## Flow 8: job closure detection

A job missing from its board is closed only after it has been missing for at least two crawls and at least 24 hours since it was last seen (`close_after_runs=2`, `close_after_hours=24`, the latter from `SEEDER_CLOSE_AFTER_HOURS`).

```mermaid
sequenceDiagram
    autonumber
    participant S as seeder runner
    participant Bd as employer board
    participant L as seeder.db SQLite
    participant PG as Postgres
    S->>Bd: fetch listings
    Bd-->>S: current listings
    S->>L: record_company_sightings
    alt seen
        L->>L: missed_runs = 0
        L->>PG: mark_verified
    else missing
        L->>L: missed_runs + 1
        alt at least 2 runs and 24 h
            L->>L: status expired
            L->>PG: expire_jobs
        else not yet
            L->>L: stay active
        end
    end
```

*Two missed crawls and a day without a sighting close a job; a failed crawl counts as nothing.*

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Crawl | `seeder/runner.py` | board discovery |
| 2 | Sightings | `seeder/database/db.py` | `record_company_sightings()` |
| 3 | Reset | `seeder/database/db.py` | `missed_runs` to 0, `last_seen_at` now |
| 4 | Verify | `seeder/database/pg.py` | `mark_verified()` |
| 5 | Miss | `seeder/database/db.py` | `missed_runs` + 1 |
| 6 | Threshold | `seeder/database/db.py` | `close_after_runs` and `close_after_hours` |
| 7 | Local expire | `seeder/database/db.py` | `seeded_jobs.status = 'expired'` |
| 8 | Remote expire | `seeder/database/pg.py` | `expire_jobs()` |

**Failures**

- A crawl that errors or returns 0 jobs records nothing, so network blips do not expire jobs.
- A reappearing job is reset to `active` by the upsert (`seeder/database/pg.py`).

---

## Flow 9: release

Hosted releases are driven by private ops tooling, not by this repository, so the exact commands are not repeated here. In outline: check that the tree is clean and on `main`, typecheck, run the unit tests (optionally the full gate), ship the source to the host, build the images, swap the image tag and restart the containers, then poll the health endpoint until it answers. Migrations run when the API container starts (`api/src/migrate.ts`, see page 08), so a release needs no separate migration step.

**Failures and rollback**

- Migration lock contention shows as an unhealthy container; the release script gives up after a timeout.
- Rollback: set the previous image tag and restart. Additive migrations make older code safe on the newer schema.

For self-host upgrades see `docs/UPGRADING.md`.

---

## Flow 10: stored ranking for one user

Depth by plan is 1,000, 5,000 and up to `RANK_STORE_MAX` (default 10,000) (`api/src/saas/rank-store.ts`).

```mermaid
sequenceDiagram
    autonumber
    participant W as RankAllControl
    participant M as matching.ts
    participant St as rank-store.ts
    participant B as rank-build.ts
    participant Wk as rank-worker.ts
    participant D as Postgres
    participant R as Redis
    W->>M: POST /v1/matches/rank-all
    M->>St: ensureRank
    St->>D: user_rank_state queued
    M-->>W: 202 queued
    loop each rank tick
        B->>D: advisory lock RANK_LOCK
        B->>D: next queued user, state building
        B->>Wk: spawn worker thread
        loop batches of jobs
            Wk->>D: stream active jobs
            Wk-->>B: progress
            B->>D: update progress
        end
        Wk->>D: insert user_rank_scores at new version
        Wk-->>B: done
        B->>D: state ready, version swapped
        B->>D: delete older versions
        B->>R: bump cand:ver:userId
    end
    loop usePoll: 5 s, 10 s, then 20 s
        W->>M: GET /v1/matches/rank-all/status
    end
    W->>M: GET /v1/matches/candidates
```

*Scores are written under a new version and swapped in, so readers never see a half-built list.*

| Step | Action | Source | Detail |
| --- | --- | --- | --- |
| 1 | Trigger | `web/src/components/RankAllControl.tsx` | button |
| 2 | Enqueue | `api/src/saas/matching.ts` | `ensureRank()`, HTTP 202 |
| 3 | State | `api/src/saas/rank-store.ts` | `queued`, target version, `rank_hash` |
| 4 | Lock | `api/src/saas/rank-build.ts` | `RANK_LOCK = 727279` |
| 5 | Spawn | `api/src/saas/rank-build.ts` | worker thread |
| 6 | Depth | `api/src/saas/rank-store.ts` | `depthCap()` per plan |
| 7 | Stream | `api/src/saas/rank-worker.ts` | scores each active job |
| 8 | Score | `api/src/saas/matchscore.ts` | `matchScore()` |
| 9 | Progress | `api/src/saas/rank-build.ts` | updates `user_rank_state` |
| 10 | Insert | `api/src/saas/rank-worker.ts` | versioned rows |
| 11 | Swap | `api/src/saas/rank-worker.ts` | `state = 'ready'` |
| 12 | Prune | `api/src/saas/rank-worker.ts` | old version removed |
| 13 | Cache | `api/src/saas/rank-build.ts` | `bumpCandidates()` |
| 14 | Read | `api/src/saas/matching.ts` | `candidatesBody()` |

**Failures**

- Profile edited mid-build: the hash no longer matches, the build is dropped and requeued (`api/src/saas/rank-build.ts`).
- Status polling is `usePoll` (`web/src/lib/usePoll.ts`): it backs off 5/10/20 s, pauses while the tab is hidden and stops after 10 minutes.
- Worker crash: the parent releases the lock, sets the state back and backs off before retrying.
- A maintenance pass every 6 hours (`PURGE_EVERY_MS`) removes scores for accounts inactive over 30 days (`api/src/saas/rank-build.ts`).

---

## Recent flow changes

- A signed-in user with a profile opening `/jobs` lands on `/matches` (For you).
- Bulk evaluate (0.5 credit per job) marks rows "AI reviewed"; sorting by AI score then lists only jobs scored 70 or more.
- Draft flows warn when the sample resume is the source; LinkedIn notes are kept locally and listed in Documents.
