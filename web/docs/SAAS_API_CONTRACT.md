# SaaS API contract

The spec for the account, billing and AI endpoints that `career-agent-api` (Fastify, `api.careeragent.fyi`) must serve for the SaaS release of `career-agent-web`. The browser side is `src/lib/saas/client.ts` (real client) and `src/lib/saas/mock.ts` (in-browser mock, `VITE_SAAS_MOCK=1`); the types are in `src/lib/saas/types.ts`. When this document and the client disagree, fix one of them in the same change.

Product rule this enforces: everything that does not call an AI model stays free and needs no account. Sign-in is required only to buy Pro or to use AI. The server, never the browser, decides plan, entitlements and credits.

## 1. Conventions

- Base URL: `https://api.careeragent.fyi` in production (`VITE_API_BASE_URL` overrides; the dev server proxies `/v1` same-origin). All paths below are under `/v1`.
- Bodies are JSON (`content-type: application/json`) both ways. Times are ISO 8601 UTC strings. Money is in major units (`299` = ₹299) in responses, matching `PlanPrice.amount`; the server converts to paise/cents for providers.
- Every request from the web app is `fetch(..., { credentials: 'include' })`.
- Errors: non-2xx with body `{ "error": "<human sentence>", "code": "<machine_code>" }`. The client shows `error` verbatim, so write it for end users. `code` is optional for the client today but required from the server so the UI can branch later. `204` has no body.
- Common codes:

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `invalid_input` | Validation failed (zod/ajv on every body). |
| 401 | `unauthenticated` | No or expired session. `GET /auth/session` uses this to mean "signed out". |
| 402 | `upgrade_required` | Signed in, but the plan lacks the feature. |
| 402 | `out_of_credits` | Plan has the feature, no credits left this period. Include `resetsAt`. |
| 403 | `csrf` | Origin check failed (see 2.3). |
| 404 | `not_found` | |
| 409 | `conflict` | E.g. checkout while already Pro. |
| 429 | `rate_limited` | Send `Retry-After` (seconds). |
| 5xx | `internal` / `upstream` | Never leak provider or stack details. |

## 2. Session model

### 2.1 Cookie

On successful sign-in the API sets one session cookie:

```
Set-Cookie: ca_session=<opaque random 256-bit id>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000
```

- Opaque id, looked up in a `sessions` table (id hash, user_id, created_at, last_seen_at, expires_at, user_agent, ip_prefix). Store only `sha256(id)` so a DB leak does not leak live sessions. No JWT: sessions must be revocable (sign-out, account delete, "sign out everywhere").
- 30-day sliding expiry: refresh `expires_at` (and re-set the cookie) at most once a day on use. Absolute cap 90 days.
- No `Domain` attribute: the cookie belongs to `api.careeragent.fyi` only.
- Rotate the id on every sign-in (no session fixation). Sign-out deletes the row and sends `Max-Age=0`.
- Nothing secret lives in the browser: no token in `localStorage`, no provider key, no payment data.

### 2.2 Cross-origin setup

`careeragent.fyi` and `api.careeragent.fyi` are different origins but the same site, so a `SameSite=Lax` cookie is sent on credentialed `fetch` from the dashboard. CORS on every `/v1/auth`, `/v1/billing`, `/v1/account`, `/v1/ai` route:

```
Access-Control-Allow-Origin: <exact origin from the allowlist, never *>
Access-Control-Allow-Credentials: true
Access-Control-Allow-Methods: GET, POST, DELETE
Access-Control-Allow-Headers: content-type
Vary: Origin
```

Allowlist: `https://careeragent.fyi`, `https://www.careeragent.fyi`, and `http://localhost:5173`-style dev origins only in non-production. Cloudflare Pages preview hosts (`*.pages.dev`) are a different site, so a Lax cookie will not flow there; previews use `VITE_SAAS_MOCK=1`. (The old same-origin `/v1` Pages proxy is gone: no build ever pointed at it.)

### 2.3 CSRF

Layered, no token needed in the client:

1. `SameSite=Lax` blocks cross-site POSTs from carrying the cookie.
2. Every state-changing request (`POST`, `DELETE`) must carry an `Origin` header in the allowlist; otherwise `403 csrf`. This also covers sibling subdomains, which Lax treats as same-site.
3. State-changing routes accept only `content-type: application/json`, which forces a CORS preflight from any other origin.
4. `GET` routes never change state (the OAuth start is a GET but only sets a short-lived state cookie and redirects).

## 3. Endpoints called by `client.ts`

Auth column: **none** = public, **session** = valid `ca_session` required (else `401`).

### 3.1 `GET /v1/auth/session` — auth: session (401 means signed out)

Response `200`: `Session`

```json
{
  "user": { "id": "usr_…", "email": "a@b.in", "name": "Asha", "avatarUrl": null, "emailVerified": true, "signInMethod": "google", "createdAt": "…" },
  "subscription": { "plan": "pro", "status": "active", "interval": "month", "currency": "INR", "currentPeriodEnd": "…", "cancelAtPeriodEnd": false, "provider": "razorpay" },
  "usage": { "creditsIncluded": 500, "creditsUsed": 12, "resetsAt": "…" },
  "entitlements": ["ai_evaluate", "ai_drafts", "ai_resume_import", "ai_tailor"]
}
```

Free users get `plan: "free"`, `status: "none"`, nulls for interval/currency/period/provider, `creditsIncluded: 0`, `entitlements: []`. Errors: `401`. The client calls this on every page load, so keep it a single indexed read and send `Cache-Control: no-store`.

### 3.2 `POST /v1/auth/email/start` — auth: none

Request `{ "email": "a@b.in" }`. Response `200 { "sent": true }`.

- Sends a 6-digit code (and optionally a magic link containing the same code) valid for 10 minutes. Store `sha256(code)`, attempts counter, expiry. A new start invalidates the previous code.
- Always answers `200 { sent: true }` for a syntactically valid address, whether or not an account exists (no account enumeration). `400 invalid_input` for a malformed address.
- Rate limits (all return `429` with `Retry-After`):
  - per email: 1 send per 60 s, 5 per hour, 10 per day;
  - per IP (/24 for IPv4, /56 for IPv6): 20 per hour;
  - global circuit breaker on the mail provider's quota.
- Disposable-domain blocklist is optional; Turnstile on this route if abuse shows up (the web app already ships `@marsidev/react-turnstile`).

### 3.3 `POST /v1/auth/email/verify` — auth: none

Request `{ "email": "a@b.in", "code": "123456" }`. Response `200 Session` plus `Set-Cookie` (2.1).

- Constant-time compare on the hash. Max 5 wrong attempts per code, then the code is burned (`400`, "request a new code"). Per-IP limit 30 verifies per hour.
- On success: create the user if new (`emailVerified: true`, `signInMethod: "email"`), mark code used, rotate session.
- Errors: `400 invalid_code` ("That code is not right or has expired."), `429`.

### 3.4 `GET /v1/auth/oauth/{google|github}?return_to=<url>` — auth: none (browser navigation, not fetch)

See section 4. Responds `302` to the provider.

### 3.5 `POST /v1/auth/signout` — auth: session (idempotent)

Response `204`, deletes the session row, clears the cookie. Returns `204` even with no session.

### 3.6 `POST /v1/billing/checkout` — auth: session

Request `{ "interval": "month" | "quarter", "currency": "INR" | "USD" }` (`quarter` = billed every 3 months; `year` is no longer sold, though `Subscription.interval` can still be `year` for a subscription that started on it). `GET /v1/billing/plans` (public) lists what is on sale: `{ "plans": [{ "interval", "currency", "amount" }] }`; the web offers the 3-month plan only when it is listed, and monthly only when the route 404s. Response `200 CheckoutOrder`:

```json
{ "provider": "razorpay", "orderId": "sub_…", "keyId": "rzp_live_…", "amount": 299, "currency": "INR" }
```

For Stripe later: `{ "provider": "stripe", "orderId": "cs_…", "checkoutUrl": "https://checkout.stripe.com/…", … }`. Errors: `400` (unknown price), `401`, `409 already_subscribed`, `429` (5 per user per 10 min). See section 5.

### 3.7 `POST /v1/billing/confirm` — auth: session

Request `{ "orderId": "sub_…", "paymentId": "pay_…", "signature": "<hex>" }` — the three values Razorpay Checkout.js returns to its `handler`. Response `200 Session` (now Pro). Errors: `400 bad_signature`, `401`, `404` (order not this user's), `409` (already confirmed: return the current `Session` with `200` instead — idempotent). See 5.2.

### 3.8 `POST /v1/billing/subscription/cancel` — auth: session

Cancels at period end (Razorpay `cancel_at_cycle_end=1`). Response `200 Session` with `cancelAtPeriodEnd: true`. A `past_due` subscription is cancelled now instead (`cancel_at_cycle_end=0`, `status: canceled`), so the user can check out again. Errors: `400 no_subscription`, `401`, `429` (10 per user per 10 min, shared with confirm), `502 upstream`.

### 3.9 Resume — removed

Razorpay cannot undo a cancellation (`cancel_scheduled_changes` only cancels a pending plan update), so there is no resume route. A user who cancelled keeps Pro until `currentPeriodEnd` and subscribes again after it; checkout answers `409 already_subscribed` until then.

### 3.10 `GET /v1/billing/invoices` — auth: session

Response `200 Invoice[]`, newest first:

```json
[{ "id": "inv_…", "date": "…", "amount": 299, "currency": "INR", "status": "paid", "url": "https://…/invoice.pdf" }]
```

`status` is `paid` or `refunded` (after a full refund); render any other value as is. `url` is a provider-hosted invoice/receipt link (Razorpay's `short_url`) or `null` until it is known. The rows are payment receipts; no GST is charged, so there is no GST invoice.

### 3.11 `DELETE /v1/account` — auth: session

Being added to the API (not live yet; the web app does not call it until it ships). Body `{ "confirm": "<account email>" }`, which must match the signed-in account's email. Response `204`. Cancels any subscription immediately (no further charges; no automatic refund of the current period unless policy says so), deletes the user and all sessions, clears the cookie. See section 8.

### 3.12 Account sync — auth: session (or the extension's bearer)

What the browser used to keep (career-agent-api `src/saas/sync.ts`, migration 0027):

- `GET`/`PUT /v1/profile/details` — `{ details: { profile: CandidateProfile, filters: SearchDefaults, pins: string[] } }`.
- `GET`/`PUT /v1/profile` — matching profile summary (`headline?`, `skills`, `target_roles`, `locations`, `excludes`, `country?`, `min_score`, `digest_enabled`, `digest_frequency?`, `push_enabled?`, `telegram_instant?`, `open_to?`, `resume_text?` max 6000 chars for matching embedding).
- `GET /v1/pipeline` → `{ items: TrackedApplication[] }`; `PUT /v1/pipeline/:id` `{ item }`; `DELETE /v1/pipeline/:id` (idempotent).
- `GET /v1/scores` → `{ scores: [{ id, score /* 0–100 */, verdict, reason, matches, gaps, scoredAt }] }`. `POST /v1/ai/evaluate` stores its results here.
- `GET /v1/drafts` → `{ drafts: SavedDraft[] }`; `PUT /v1/drafts` `{ draft }` (the latest 24 are kept).
- `GET`/`PUT /v1/answers`, `DELETE /v1/answers/:key` — saved application answers.
- `POST /v1/account/import` — `{ details?, pipeline?, scores?, drafts?, answers? }`: adds what the account lacks, never overwrites.

## 4. OAuth flow (Google, GitHub)

```
web /signin ──navigate──▶ GET /v1/auth/oauth/google?return_to=https://careeragent.fyi/auth/callback?next=%2Fdrafts
api: validate return_to, create state + PKCE verifier, Set-Cookie ca_oauth=<signed {state, verifier, return_to}>; HttpOnly; Secure; SameSite=Lax; Max-Age=600
     302 ▶ provider authorize URL (state, code_challenge S256, scope: openid email profile | read:user user:email)
provider ──302──▶ GET /v1/auth/oauth/google/callback?code&state
api: check state == cookie, exchange code with verifier, fetch verified email
     upsert user, rotate session, Set-Cookie ca_session, clear ca_oauth
     302 ▶ return_to
web /auth/callback: GET /v1/auth/session, then navigate to next
```

- `return_to` must be an absolute URL whose origin is in the CORS allowlist and whose path is `/auth/callback`; anything else falls back to `https://careeragent.fyi/auth/callback`. This prevents open redirects. The web side additionally sanitises `next` (`src/components/auth/next.ts`).
- Errors redirect to `return_to` with `?error=<code>&error_description=<sentence>` appended (the callback page shows `error_description`): user cancelled, state mismatch, provider error, unverified email.
- Account linking: match on verified email. A Google sign-in for an email that already has an email-code account signs into that account. GitHub: use the primary verified email from `/user/emails`; refuse (`error=unverified_email`) if none.
- Store provider subject ids in `identities (user_id, provider, subject)`; never store provider access tokens beyond the exchange.

## 5. Payments (Razorpay first, INR)

The server owns prices: `PLANS` in `src/lib/saas/plans.ts` is display-only, and the server creates orders from its own price table (Razorpay Plan ids per interval/currency). A tampered client can change what it shows, never what it charges.

### 5.1 Create (server side)

`POST /v1/billing/checkout`:

1. Look up the Razorpay `plan_id` for `(pro, interval, currency)`. USD returns `400` until Stripe ships (or route USD to Razorpay international if enabled).
2. Create or reuse the Razorpay customer for the user (store `razorpay_customer_id`).
3. Create a Razorpay **Subscription** (`plan_id`, `customer_id`, `total_count` 120 for monthly / 40 for 3-month, `notes.user_id`). UPI AutoPay and card mandates both work on subscriptions. Store `checkouts (id, user_id, provider_ref = sub_id, interval, currency, amount, status = created, created_at)`.
4. Return `{ provider: "razorpay", orderId: sub_id, keyId: RAZORPAY_KEY_ID, amount, currency }`. The web opens Checkout.js with `subscription_id: orderId`. `keyId` is the public key id; the key secret never leaves the server.

(One-off orders, if ever needed for top-up credits, use `orders.create` and the same confirm path with `razorpay_order_id`.)

### 5.2 Verify (server side)

`POST /v1/billing/confirm` with `{ orderId, paymentId, signature }`:

- Subscription: `expected = HMAC_SHA256(key_secret, paymentId + "|" + orderId)`. Order: `HMAC_SHA256(key_secret, orderId + "|" + paymentId)`. Compare in constant time.
- Check `orderId` belongs to the signed-in user and is in `created` state. Optionally fetch the payment from Razorpay to confirm `status = captured|authorized` and the amount.
- On success: mark checkout `paid`, upsert the subscription (`plan = pro`, `status = active`, period from Razorpay `current_start/current_end`), grant the period's credits, return `Session`.
- This call is a fast path for the UI only. If the browser closes before it runs, the webhook (5.3) completes the same transition. Both paths must be idempotent (5.4).

### 5.3 Webhooks: the source of truth

`POST /v1/billing/webhooks/razorpay` (no session, no CORS, not called by the web app):

- Verify `X-Razorpay-Signature = HMAC_SHA256(webhook_secret, raw_body)` on the **raw** bytes before parsing; reject `400` otherwise. Use a separate webhook secret from the API key secret.
- Respond `200` quickly; process in a job queue or the same request if fast. Razorpay retries non-2xx.
- Events and effects:

| Event | Effect |
|---|---|
| `subscription.authenticated` / `subscription.activated` | `status = active`, set period, grant credits. |
| `subscription.charged` | Renewal: new period, **reset** credits to the plan's allowance, record invoice. |
| `subscription.pending` / `subscription.halted` / `subscription.paused` | `status = past_due`; keep access until period end + 3-day grace. Only `active` moves the period. |
| `subscription.resumed` | `status = active`. |
| `subscription.cancelled` / `subscription.completed` | Access until `currentPeriodEnd`, then `plan = free`. A canceled row is never reopened by a later event. |
| `invoice.paid` | Store the invoice's `short_url` as its `url`. |
| `payment.failed` | Log; email the user; no state change beyond `past_due` signals. |
| `refund.processed` | Record on invoice; if a full refund of the current period, end access now. |

- Renewals, failures and cancellations are **only** driven by webhooks (plus a daily reconcile job that fetches each active subscription from Razorpay and fixes drift). Never by the browser.

### 5.4 Idempotency

- Store every webhook `event.id` (header `x-razorpay-event-id`) in `webhook_events (id PK, received_at, type)`; a duplicate insert means "already processed": return `200` and stop.
- State transitions are guarded by the current state (e.g. only `created → paid`), in a DB transaction with the credit grant, so `confirm` and the `activated` webhook racing each other apply once.
- Credit grants are keyed by `(subscription_id, period_start)`; a second grant for the same period is a no-op.
- `POST /v1/billing/checkout` reuses an unpaid checkout for the same user/interval/currency created in the last 30 minutes instead of creating a new subscription.

## 6. AI calls and metering

Today every AI feature runs in the extension with the user's own key (BYOK). In the SaaS build that path is off (`BYOK_ENABLED = false` in `src/lib/saas/flags.ts`) and AI runs on the server. The browser never holds a provider key; the API holds them (Gemini, OpenAI, Anthropic, Groq…) and picks the model.

These endpoints are in `client.ts` and called through `src/lib/saas/ai.ts`, which keeps the credit meter in step and maps 401/403/402 onto the existing gate. The table below is the original sketch; **6.1 below is what is built and what the client calls**:

| Method, path | Feature | Request | Response | Credits |
|---|---|---|---|---|
| `POST /v1/ai/evaluate` | `ai_evaluate` | `{ jobs: [{ id, title, company, location?, description }] }` (max 20, description ≤ 4000 chars), `profile` | `{ results: JobEvaluation[], creditsLeft }` | 1 per job scored |
| `POST /v1/ai/draft` | `ai_drafts`, or `ai_tailor` when `kind = "resume"` | `{ kind: "cover_letter" \| "cold_email" \| "resume", job: { title, company, description }, profile, baseResume? }` | `{ text, pdf?, changes?, creditsLeft }` | 1 |
| `POST /v1/ai/resume-import` | `ai_resume_import` | `{ fileName, mimeType: "application/pdf", data: <base64 ≤ 5 MB> }` | `{ profile, filters, creditsLeft }` | 1 |

Rules for every `/v1/ai/*` route (auth: session, CSRF as 2.3):

1. Check entitlement for the feature, else `402 plan_required`.
2. **Reserve** credits atomically before calling the model: `UPDATE usage SET credits_used = credits_used + :n WHERE user_id = :u AND period_start = :p AND credits_used + :n <= credits_included` — zero rows means `402 credits_exhausted` with `{ resetsAt }`. For a batch, reserve `min(n, remaining)` and score only that many.
3. Call the model. On failure, refund the unspent reservation; on partial success, refund the unused part. Bill only for results returned.
4. Write a `usage_events (id, user_id, feature, credits, model, tokens_in, tokens_out, cost_estimate, status, created_at)` row for audit and for the activity log.
5. Per-user rate limit independent of credits (e.g. 60 requests/min) and a per-request token cap, so a single call cannot burn the provider budget.
6. Profile and resume text are sent per request and **not stored** beyond the request (except the 30-day `usage_events` metadata, which holds no content).

`Session.usage` reflects the server counters; the client refreshes the session after each AI call (or reads `creditsLeft` from the response). The client-side gate (`UpgradeGate`, `useAiGate`) only avoids pointless 402s; the server re-checks every call.

### 6.1 Endpoints (as built)

What `career-agent-api` serves today (`src/saas/ai.ts`, `src/saas/credits.ts`) and `client.ts` calls (`evaluate`, `draft`, `resumeImport`). Where this section and the table above differ, this section wins.

Common to all three: auth session, CSRF as 2.3, and in this order:

| HTTP | `code` | When |
|---|---|---|
| 401 | `unauthenticated` | No session. |
| 400 | `invalid_input` | Body fails validation (limits below). 413 for an oversized body. |
| 429 | `rate_limited` | More than 30 AI requests per user per minute (`AI_RATE_LIMIT_PER_MIN`). `Retry-After: 60`. |
| 403 | `upgrade_required` | Plan lacks the feature (Free). The model is not called. |
| 402 | `out_of_credits` | No credits left this period. Body also has `resetsAt` (ISO). The model is not called. |
| 502 | `upstream` | Model failed or returned output that does not validate. Every reserved credit is refunded; the provider's error is never passed through. |

Credits are reserved before the model call in one conditional upsert (concurrent requests cannot overspend), refunded in full on failure and in part for results the model did not return. Each request writes a content-free `ai_requests` row (feature, model, credits billed, tokens, cost estimate, status). The credit period is monthly, anchored on the subscription's `currentPeriodEnd` (3-month plans get 500 each month); `Session.usage.resetsAt` is the end of that month. `creditsLeft` in every success response is `creditsIncluded - creditsUsed` after the call.

#### `POST /v1/ai/evaluate` — feature `ai_evaluate`, 0.5 credit per result returned

```ts
// request (≤ 256 KB)
{ jobs: AiJob[]   /* 1–20 */, profile: CandidateProfile /* ≤ 20,000 chars as JSON */ }
interface AiJob { id: string; title?: string; company?: string; location?: string; description?: string /* ≤ 4000 */ }
// response 200
{ results: JobEvaluation[], creditsLeft: number }
// JobEvaluation = { id, score /* 0–100 */, verdict: 'PASS' | 'MARGINAL' | 'FAIL', reason, matches: string[], gaps: string[], evaluatedAt }
```

A job sent without `description` is looked up by `id` in the API's jobs index (ids from `GET /v1/jobs`); unknown ids are skipped and not billed (`404 not_found` if none are left). With fewer credits left than jobs, only the first `remaining` jobs are scored. Results come back in any order; a job the model could not score is missing from `results` and not billed.

#### `POST /v1/ai/draft` — feature `ai_drafts`, 0.5 credit

```ts
// request (≤ 128 KB)
{ kind: 'cover_letter' | 'cold_email' | 'answer',
  job: { title: string; company: string; description?: string /* ≤ 8000 */ },
  profile: CandidateProfile,
  question?: string /* required for kind 'answer', ≤ 2000 */ }
// response 200
{ kind, text: string, creditsLeft: number }
```

`cold_email` text starts with the subject line. The tailored resume (`kind: 'resume'`, feature `ai_tailor`) is not built yet.

#### `POST /v1/ai/resume-import` — feature `ai_resume_import`, 1 credit

```ts
// request (≤ 128 KB): the resume's text, extracted in the browser
{ resumeText: string /* 50–50,000 chars */ }
// response 200
{ profile: ImportedProfile, creditsLeft: number }
// ImportedProfile = CandidateProfile fields firstName, lastName, email, phone, location, linkedinUrl,
// githubUrl, portfolioUrl, headline, summary, skills, keyAccomplishments, experiences, education
// (experiences/education items carry fresh ids); missing values are '' or [].
```

The client merges `profile` into the stored profile; nothing about the resume is kept on the server.

## 7. Entitlements

| Plan | Entitlements | Credits / period | Price (display) |
|---|---|---|---|
| Free | all four below, while the plan has credits | 10 a calendar month (UTC) | ₹0 |
| Basic | `ai_evaluate`, `ai_drafts`, `ai_resume_import`, `ai_tailor` | 400 a billing month | ₹149/month |
| Pro | the same, plus background matching and match alerts | 1,000 a billing month (3-month and one-time periods reset monthly) | ₹299/month, ₹799/3 months; $9/month (Stripe, later) |

Prices are the whole amount: no GST is charged. Credits are one weighted pool (`AI_CREDIT_WEIGHTS`); a call short of credits answers `402 out_of_credits { needed, left, resetsAt }`. The API's `openapi.yaml` is the reference for the session `usage.credits`, `GET /v1/billing/plans` (`plans[].plan`, `credits`, `weights`), checkout `mode: 'once'` and `POST /v1/billing/change-plan`.

| Feature | What it gates in the web app | Credit cost |
|---|---|---|
| `ai_evaluate` | Evaluate with AI on For you (batch); the Evaluate CTA in the job reading pane | 1 per posting |
| `ai_drafts` | Drafts: cover letter, cold email | 1 per draft |
| `ai_tailor` | Drafts: tailored resume | 3 per resume (`POST /v1/ai/tailor`; AI chat edits on the draft, `POST /v1/ai/resume-chat`, and the PDF from `POST /v1/resume/render` are free) |
| `ai_resume_import` | Profile: Fill from resume with AI | 1 per import |

Status to entitlement mapping: `active`, `trialing` → Pro entitlements. `past_due` → Pro entitlements until `currentPeriodEnd` + 3 days. `canceled` with `cancelAtPeriodEnd` → Pro until `currentPeriodEnd`. Otherwise Free. Credits do not roll over. Keep this table in the server as the single definition and mirror it in `src/lib/saas/plans.ts` / `types.ts`.

## 8. Data retention and deletion

What the API stores per user: email, name, avatar URL, identities (provider + subject), sessions, subscription and checkout records, invoices, credit counters, `usage_events` metadata, and the account sync data (section 3.12): the full profile, pipeline, scores, drafts and saved answers. Free text in those is AES-256-GCM encrypted (`FILE_ENC_KEY`); pipeline status, dates and job ids are plain columns. All of it goes with the account.

| Data | Retention |
|---|---|
| Email codes | Until used or 10 minutes; purge after 24 h. |
| OAuth state cookie | 10 minutes. |
| Sessions | Until sign-out, expiry (30 days sliding, 90 absolute) or account delete. |
| AI request content (profile, job text, resume PDF) | Not stored; held in memory for the request only. Use provider settings / endpoints that do not train on or retain inputs where available. |
| `usage_events` | 13 months (billing disputes), content-free. |
| Webhook events | 90 days. |
| Payments, invoices | As long as tax law requires (India: 8 years for accounting records), kept after account deletion in a detached form (no link to a live user beyond the invoice's own billing name/email). |
| Server logs | 14 days; IPs truncated; no request bodies on `/v1/ai/*`. |

`DELETE /v1/account`: cancel the provider subscription immediately, delete user, identities, sessions, credit counters and `usage_events`, detach invoices as above, and ask Razorpay to delete the customer where its API allows. Complete within 30 days (immediately for the DB rows). `GET /v1/account/export` (session auth; returns the account's data as JSON) is being added alongside it, for parity with the app's local Export; neither route is live yet.

## 9. Open items for the API work

- `/v1/ai/*` endpoints and their client methods (section 6), then switch the web app's AI actions from the extension bridge to them when `BYOK_ENABLED` is false.
- `/checkout` query parameters: the upgrade dialog links to `/checkout?interval=month&currency=<INR|USD>&next=<path>`; the checkout page should read them.
