# CareerAgent API

[![CI](https://github.com/koteshrv/career-agent-api/actions/workflows/ci.yml/badge.svg)](https://github.com/koteshrv/career-agent-api/actions/workflows/ci.yml)
[![API Status](https://img.shields.io/website?url=https%3A%2F%2Fapi.careeragent.fyi%2Fhealth&label=api&up_message=online&down_message=offline)](https://api.careeragent.fyi)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

The public job registry behind the open-source [CareerAgent](https://github.com/koteshrv/career-agent) tools: a searchable index of job postings, plus the endpoints the community uses to report and curate it (jobs are loaded by the seeder straight into Postgres). Built with Node.js, Fastify, PostgreSQL, and Redis.

## Contents

- [Overview](#overview)
- [Run it yourself](#run-it-yourself)
- [Quick Start](#quick-start)
- [API Documentation](#api-documentation)
- [Production Deployment](#production-deployment-docker)
- [Local Development](#local-development)
- [Contributing](#contributing)
- [Security & Architecture Notes](#security--architecture-notes)
- [License](#license)

## Overview

The index itself is public and anonymous — nobody signs up to search it or report a bad posting. The only thing an account buys is the paid AI layer on top (`/v1/ai/*`). Because every contribution is anonymous, abuse is contained by per-client rate limits, input limits, and human review rather than by identity:

- **Search** — full-text search over title, company, description and extracted skills, with country, workplace and recency filters.
- **Community moderation** — three distinct clients reporting a job hide it from search and alert the admins (Discord and/or Telegram), who restore it or mark it expired.
- **Accounts** — optional, and only for the AI layer: email code or Google/GitHub sign-in, plans: Free, Plus and Pro (two one-time 30-day passes: Plus ₹149 offer / ₹199 list, 200 credits; Pro ₹249 offer / ₹299 list, 400 credits, instant alerts; no auto-renew), and one weighted pool of AI credits: Free 10 a calendar month, Plus 200, Pro 400 a billing month (`AI_CREDITS_*`), within the daily caps. Background matching, Telegram alerts and the digest are Pro-only. No GST is charged: the prices are the whole amount. `DELETE /v1/account` ends access at once and keeps the account's rows for 90 days (fraud and billing checks only), then `POST /v1/cron/purge-deleted` erases them; invoices stay as payment records with no user attached.
- **Privacy** — client IPs are never stored; only a keyed hash, used to tell reporters apart. AI requests are logged as metadata only: never the prompt, profile, resume or model output.

### How a request authenticates

| Route group | Credential |
|---|---|
| The index (`GET /v1/jobs`, `/v1/companies`, `/v1/countries`, every `POST` contribution route) | `Authorization: Bearer <reader JWT>`, issued by `POST /v1/auth/session` against a Cloudflare Turnstile token. Or `x-api-key: $NODE_API_KEY` for trusted server-to-server callers (the seeder), or `x-node-token: <token>` from `POST /v1/account/node-tokens` for self-hosted installs. |
| Accounts, billing and AI (`/v1/auth/email/*`, `/v1/auth/oauth/*`, `/v1/account`, `/v1/account/node-tokens`, `/v1/billing/*` except the two below, `/v1/ai/*`, `/v1/profile`, `/v1/matches`, and the account sync routes below) | The `ca_session` cookie (`HttpOnly`, 30 days, sliding, capped at 90). State-changing calls also need an allowlisted `Origin` and a JSON body — see `ALLOWED_ORIGIN`. |
| `POST /v1/billing/webhooks/razorpay` | `x-razorpay-signature` over the raw body. |
| `POST /v1/billing/reconcile`, `POST /v1/cron/alerts`, `POST /v1/cron/match`, `POST /v1/cron/digest`, `POST /v1/cron/purge-deleted` | `x-cron-token: $CRON_TOKEN`. Without a match it answers `404`. |
| `POST /v1/digest/unsubscribe?token=` | The signed token in the digest's `List-Unsubscribe` header (RFC 8058 one-click). No session. |
| `POST /v1/telegram/webhook/:secret` | `TELEGRAM_WEBHOOK_SECRET`, both as the last path segment and in Telegram's `X-Telegram-Bot-Api-Secret-Token` header. Otherwise `404`. |
| `GET /v1/config` | None (public, `Cache-Control: public, max-age=300`). |

## Run it yourself

The whole CareerAgent stack (web app, this API, a crawler, Postgres) runs on your own machine with one `docker compose up`, with no account and no billing: start from the front-door repo, **https://github.com/koteshrv/career-agent**. This repo's part is the `selfhost` image (the Dockerfile's default, last stage):

```bash
docker build -t ghcr.io/koteshrv/career-agent-api:selfhost .
```

It runs with `SELFHOST=1`: one local user with every feature, nothing billed, your own AI provider, a Host-header guard, and a generated secret and extension token under the `/data` volume. Env vars, auth model, routes, telemetry (one anonymous weekly heartbeat, `TELEMETRY=off` stops it) and backups: [docs/SELFHOST.md](docs/SELFHOST.md).

## Quick Start

```bash
curl https://api.careeragent.fyi/health
# {"status":"ok","database":"ok","redis":"ok","version":"...","commit":"..."}
```

Reading the index needs a reader token, which costs nothing but a Turnstile challenge — the web app at [careeragent.fyi](https://careeragent.fyi) solves one for you, or `POST /v1/auth/session` with a token of your own:

```bash
TOKEN=$(curl -fsS -X POST https://api.careeragent.fyi/v1/auth/session \
  -H 'content-type: application/json' -d '{"token":"<turnstile token>"}' | jq -r .session_token)

curl -H "Authorization: Bearer $TOKEN" \
  "https://api.careeragent.fyi/v1/jobs?q=python,golang&country=IN&limit=5"
```

## API Documentation

- **[postman/postman_collection.json](postman/postman_collection.json)** — ready-to-run requests for the index endpoints (it does not cover the account, billing and AI routes)

| Endpoint | Purpose |
|---|---|
| `GET /v1/jobs` | Search active jobs (20 per page, up to 500 deep) |
| `GET /v1/jobs/:id` | One job with its full description |
| `GET /v1/companies` | Companies in the index with their job counts, and index totals |
| `GET /v1/countries` | Countries that currently have active jobs |
| `POST /v1/jobs/check` | Which of these fingerprints are already indexed? |
| `POST /v1/jobs/report` | Report a dead, closed, spam or mislabelled job |
| `POST /v1/telemetry/heartbeat` | Liveness beacon for scraper nodes |
| `POST /v1/telemetry/funnel` | Anonymous application outcome |
| `GET /v1/intelligence/company/:slug` | Aggregated response rates for a company |
| `POST /v1/boards/discover` | Suggest a newly found careers board |
| `POST /v1/auth/session` | Trade a Turnstile token for a reader JWT |
| `GET /` | API metadata |
| `GET /health` | Database and Redis status, running build |

Accounts, billing and the paid AI layer:

| Endpoint | Purpose |
|---|---|
| `GET /v1/auth/session` | The signed-in user, subscription (`plan` free/plus/pro, `once`, `nextPlan`), AI credit usage and entitlements |
| `POST /v1/auth/email/start` | Email a six-digit sign-in code |
| `POST /v1/auth/email/verify` | Exchange the code for a session cookie |
| `GET /v1/auth/oauth/{google,github}` | Start an OAuth sign-in (PKCE) |
| `GET /v1/auth/oauth/{provider}/callback` | Finish it and redirect back to the web app |
| `POST /v1/auth/signout` | End this session |
| `POST /v1/billing/checkout` | `{plan?: 'plus'|'pro', interval: 'month', currency, mode?: 'subscription'|'once'}`: buy Plus or Pro, with `mode:'once'` a Razorpay order for 30 days with no auto-renew. `plan` defaults to `pro`; `basic` (web builds before migration 0067) is read as `pro`. Allows upgrading Plus -> Pro (replaces pass, unused days not refunded). Buying the same active plan gets 409 `already_subscribed`. INR only so far |
| `POST /v1/billing/change-plan` | Legacy (web builds before 0067): the same as checkout |
| `POST /v1/billing/confirm` | Confirm the payment Checkout.js returned: a subscription's `payment_id|subscription_id` signature, or an order's `order_id|payment_id`, after which the payment is fetched and must be captured, for the order, at the full price |
| `POST /v1/billing/subscription/cancel` | Cancel at the end of the paid period (a `past_due` one ends now). Razorpay cannot undo a cancellation: to continue after the period, subscribe again |
| `GET /v1/billing/invoices` | This account's invoices |
| `GET /v1/pricing` | Public: two-tier pricing details (`{ currency: 'INR', validity_days: 30, tiers: [{ id, name, list, price, credits, instant_alerts, offer: { active } }], per_action: [...] }`), with legacy fields `price`, `list`, `credits`, `early` mirroring Pro for older web builds |
| `GET /v1/billing/plans` | Public: the plans on sale (`{plan, interval, currency, amount}`: Pro and Plus `month` at current pass prices, Pro listed again as `basic` for web builds before 0067), `credits: {free, plus, pro, basic}` (`basic` mirrors `pro`), the `weights`, and `free_credits` (Free's credits, for older web builds) |
| `POST /v1/billing/webhooks/razorpay` | Provider webhook (signature-verified); the events to register are under [Razorpay setup](#razorpay-setup). A full refund ends Pro at once and cancels the subscription. |
| `POST /v1/billing/reconcile` | Cron: re-check subscriptions against the provider |
| `POST /v1/ai/evaluate` | Score up to 20 jobs against a profile (1 credit each); scores for CareerAgent jobs are kept in the account (`GET /v1/scores`), replacing an earlier score of the same job |
| `POST /v1/ai/draft` | Cover letter, cold email or application answer (1 credit) |
| `POST /v1/ai/resume-import` | Turn resume text into a structured profile (1 credit); also seeds the matching profile |
| `GET`/`PUT /v1/profile` | The matching profile background matching and the alerts use. Alerts: `push_enabled`, `digest_enabled` (default `false`), `digest_frequency` (`weekly` default, or `daily`), `digest_weekday` (0 = Sunday … 6, UTC; weekly digests go on Monday when unset). Optional India fields: `current_ctc_lpa`, `expected_ctc_lpa`, `notice_days`, `serving_notice`, `last_working_day`, `preferred_cities`, `work_mode` (`remote`/`hybrid`/`onsite`), `total_yoe`, `relevant_yoe`, `fresher`, `grad_year`; the matcher filters on `preferred_cities` and `work_mode` |
| `GET /v1/matches` | Stored scores (background and `POST /v1/ai/evaluate`) at or above the profile's `min_score` (`limit`, `before`) |
| `GET`/`PUT /v1/profile/details` | Account sync: the web app's whole profile (contact, experience, education, search defaults, pins) as one JSON document, `{ details }`, at most 400,000 characters. Encrypted at rest |
| `GET /v1/pipeline`, `PUT`/`DELETE /v1/pipeline/:id` | Account sync: tracked postings, `{ item: { status, company, title, url, notes, appliedDate, followUpDate, followedUp, ... } }`. `:id` is a CareerAgent job id or the client's own (`[A-Za-z0-9_.:-]{1,64}`); at most 2,000 per account. Status, dates and job id are plain columns (per-job counts are a `GROUP BY job_id, status`); the rest is encrypted. `DELETE` is idempotent |
| `GET /v1/scores` | Account sync: every score the account holds, newest 5,000, `{ scores: [{ id, score, verdict, reason, matches, gaps, scoredAt }] }` |
| `GET`/`PUT /v1/drafts` | Account sync: generated drafts, `{ draft: { key, kind, text, ... } }`, newest 24 kept. Encrypted |
| `GET`/`PUT /v1/answers`, `DELETE /v1/answers/:key` | Account sync: saved application answers `{ question, answer }`, keyed by the normalized question, newest 200 kept. Encrypted |
| `DELETE /v1/account` | Self-serve deletion of the signed-in account: body `{confirm: <own email>}`, no id; 204, cookie cleared; admins refused; 5 an hour. |
| `GET /v1/account/export` | Everything stored for the signed-in account as a JSON download (import-compatible keys); 5 an hour. |
| `POST /v1/account/import` | Account sync: a browser's copy (`details`, `pipeline`, `scores`, `drafts`, `answers`), once. Adds only what the account does not have, never overwrites; returns how many of each were added. 20 an hour |
| `GET /v1/matches/candidates` | Stage 1 alone, no AI: up to `limit` (default 50, max 200) likely matches, best first, `{ mode: 'vector' \| 'keyword', candidates: [{ job, similarity, score }] }`; `score` is set once stage 2 scored the job |
| `POST /v1/cron/embed` | Cron: embed new or changed active jobs and changed profiles (pgvector only) |
| `POST /v1/cron/match` | Cron: score new jobs for every Pro user with a profile (its own daily allowance, not the monthly ones) |
| `POST /v1/cron/alerts` | Cron: cheap instant alerts pass for Pro users with Telegram or push enabled (stage 1 matching, no LLM calls) |
| `POST /v1/cron/digest` | Cron: email each Pro user who turned the digest on their unemailed matches (daily, or weekly on their weekday) |
| `POST /v1/cron/purge-deleted` | Cron: hard-delete accounts deleted more than 90 days ago, `{ purged }` |
| `GET`/`POST /v1/digest/unsubscribe` | Unsubscribe page / one-click unsubscribe from the digest |
| `GET`/`POST`/`DELETE /v1/telegram/link` | Telegram alerts (Pro): `GET` is `{available, linked, username, linked_at}`; `POST` returns `{url}`, a `https://t.me/<bot>?start=<code>` link whose one-time code lasts 15 minutes (`403 upgrade_required` below Pro, `503` without the bot); `DELETE` unlinks |
| `POST /v1/telegram/webhook/:secret` | Telegram's webhook: `/start <code>` links the chat, `/stop` unlinks it |
| `GET /v1/config` | Public: `{extension: {storeUrl?, id, version?}}` for the web app |
| `POST`/`GET /v1/account/node-tokens`, `DELETE /v1/account/node-tokens/:id` | Tokens a self-hosted install sends as `x-node-token` |
| `GET /v1/feed/jobs?cursor=&limit=&countries=&remote=&since=` | The self-hosted feed: `x-node-token` only. Active jobs changed since the cursor in `(updated_at, id)` order, plus `{id, status:'closed'}` tombstones once a cursor is given; `{jobs, next_cursor, has_more}`, at most 500 per page. Counted against the token owner's daily feed quota (`X-Quota-Limit`/`X-Quota-Remaining`, `429` + `Retry-After` when spent). See `src/saas/feed.ts` |

Index errors are `{ "error": "..." }`, with a `requestId` on server-side failures. The account, billing and AI routes add a stable machine-readable code: `{ "error": "<text for the user>", "code": "unauthenticated" | "upgrade_required" | "out_of_credits" | ... }`. Every response carries an `x-request-id` header matching the server log line.

### Pricing Contract (`GET /v1/pricing`)

`GET /v1/pricing` returns both tiers in `tiers` while maintaining top-level fields for backward compatibility with older web clients:

```json
{
  "currency": "INR",
  "validity_days": 30,
  "tiers": [
    {
      "id": "plus",
      "name": "Plus",
      "list": 199,
      "price": 149,
      "credits": 200,
      "instant_alerts": false,
      "offer": { "active": true }
    },
    {
      "id": "pro",
      "name": "Pro",
      "list": 299,
      "price": 249,
      "credits": 400,
      "instant_alerts": true,
      "offer": { "active": true }
    }
  ],
  "price": 249,
  "list": 299,
  "credits": 400,
  "early": { "active": true, "limit": 200, "taken": 0, "left": 200 },
  "per_action": [ ... ]
}
```

Top-level `price`, `list`, `credits`, and `early` describe the 'pro' tier for older web builds.

## Production Deployment (Docker)

### 1. Configure the Environment
1. Clone this repository to your server.
2. Copy the environment template and fill it in:
   ```bash
   cp .env.example .env
   ```

| Variable | Required | Purpose |
|---|---|---|
| `IP_SALT` | yes | Secret key for hashing client IPs. Generate with `openssl rand -hex 32`. The container refuses to start without it. |
| `DB_PASSWORD` | yes | Password for the bundled Postgres (alphanumeric). |
| `TRUSTED_IP_HEADER` | behind a proxy | Header your reverse proxy sets with the real client IP, e.g. `cf-connecting-ip`. |
| `ALLOWED_ORIGIN` | for browsers | Comma-separated origins allowed by CORS (`Authorization` and the session cookie are allowed from them), and the only origins accepted on a state-changing account/billing/AI call or as an OAuth `return_to`. |
| `DISCORD_WEBHOOK_URL` | no | Admin alerts to a Discord channel. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | no | Admin alerts to a Telegram chat. Not the alerts bot below. |
| `JWT_SECRET` | yes | Signs the Turnstile-backed reader token. The container refuses to start without it. |
| `NODE_API_KEY` | for the seeder | Shared secret trusted server-to-server callers send as `x-api-key` instead of a reader JWT. |
| `SEO_PROXY_KEY` | optional | Shared secret the website's Pages Function sends as `x-seo-key` with the crawler's address in `x-seo-ip`, so `/v1/seo/*` quota counts each crawler separately. Not needed by the public `/j/:id`. |
| `CRON_TOKEN` | with billing | Shared secret for the cron-only routes (`POST /v1/billing/reconcile`, `/v1/cron/embed`, `/v1/cron/alerts`, `/v1/cron/match`, `/v1/cron/digest`, `/v1/cron/purge-deleted`, see below). Unset leaves them at 404. |
| `MATCH_MAX_PER_USER` | no | Jobs scored per user per `POST /v1/cron/match` run (default 50). |
| `MATCH_DAILY_PER_USER` | no | Jobs scored per user per UTC day by background matching, separate from the monthly AI credits (default 40). |
| `MATCH_STAGE1_K` | no | Stage 1: jobs ranked per user without AI, of which stage 2 takes the best (default 200, max 1,000). |
| `MATCH_STAGE2_N` | no | Stage 2: of those, how many the model scores per user per run, also bounded by `MATCH_MAX_PER_USER` and what is left of `MATCH_DAILY_PER_USER` (default 30). |
| `EMBED_COUNTRIES` | no | Comma list of ISO codes; `POST /v1/cron/embed` then embeds only active, unflagged jobs in those countries (a job with no country counts when `IN` is listed and its location names an Indian city) and deletes the embeddings of jobs outside them. Empty = all. Beta: `IN`. |
| `RETENTION_DAYS` | no | Nightly (03:xx UTC, inside the API) the API deletes `product_events`, `error_log` and `cron_runs` rows older than this many days. Default 90; a whole number of 7 or more, anything else falls back to 90. `ai_requests` and `admin_audit` are never pruned. `GET /v1/admin/retention` shows the policy and table sizes. |
| `EMBED_BUDGET_EXEMPT` | no | `true` (free-tier Gemini keys): embedding ignores `AI_DAILY_BUDGET_USD` and logs no cost, so a ~100k-job backfill (~$9 at paid rates) cannot pause matching. Default off. |
| `EMBED_TPM` / `EMBED_RPM` / `EMBED_RPD` | no | Per-key embedding pacing (28000 tokens/min, 90 requests/min, 950 requests/day). |
| `MATCH_ALL_USERS` | no | `true`: `POST /v1/cron/match` serves every user with a profile, not only Pro (stage 1 for all, stage 2 for non-Pro limited to `MATCH_DAILY_FREE`); Pro users go first. `GET /v1/matches` and `/candidates` are open to every signed-in user either way. Default off. |
| `MATCH_DAILY_FREE` | no | Jobs scored per non-Pro user per UTC day when `MATCH_ALL_USERS=true` (default 15, one model call). |
| `ADMIN_EMAILS` | no | Comma list of owner addresses the admin proxy may act as (`/v1/admin/*` accepts only `ADMIN_PROXY_TOKEN` from the dashboard, never a session cookie); unset = nobody. |
| `FEEDBACK_PER_HOUR` | no | `POST /v1/feedback` per client per hour (default 10). |
| `EMBED_DAILY_MAX` | no | Jobs `POST /v1/cron/embed` embeds per UTC day (default 50,000). Profiles are not counted. |
| `GEMINI_EMBED_MODEL` | no | Embedding model (default `gemini-embedding-2`, 768 dimensions). Changing it re-embeds every job and profile, within `EMBED_DAILY_MAX`. |
| `DIGEST_FROM` | no | Sender of the match digest (default `EMAIL_FROM`). Replies go to `EMAIL_REPLY_TO` (default `support@careeragent.fyi`), like every email. |
| `DIGEST_DAILY_LIMIT` | no | Digest emails per UTC day (default 50), under `EMAIL_DAILY_LIMIT`, so sign-in codes always have the rest. |
| `DIGEST_SECRET` | no | Signs the digest's unsubscribe links (default `JWT_SECRET`). Setting or changing it voids the links in emails already sent. |
| `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_SECS` | no | Blanket per-client-IP limit (default 300 per 60 s); `/health` and `/v1/billing/webhooks/*` are exempt. Over it: `429` with `Retry-After`. Signed-in accounts are also limited to 30 searches and 60 job-detail opens a minute (`429 {code:'rate_limited'}`). The edge rule in front of it: [docs/CLOUDFLARE_RATE_LIMIT.md](docs/CLOUDFLARE_RATE_LIMIT.md). |
| `QUOTA_ANON_RESULTS`, `QUOTA_FREE_RESULTS`, `QUOTA_PRO_RESULTS` | no | How deep one search (`GET /v1/jobs` with any filter) pages for a signed-out client, a Free and a Pro account (default 100 for all). Past it: no more rows, `has_more: false` and `capped: true, cap, reason` (`sign_in`, `upgrade`, `narrow`). `NODE_API_KEY` callers and clients with no trusted public address are not capped. |
| `QUOTA_ROWS_ANON` | no | Daily safety net for a signed-out client IP: postings served by searches plus one per job opened (default 1,000 per address and browser fingerprint: User-Agent, Accept-Language, client hints; `QUOTA_ROWS_ANON_IP`, default 10,000, caps the address as a whole). Also 20 searches a minute per address. Over it: `429 {code:'daily_quota', reason:'sign_in'}` with `Retry-After` to midnight UTC. |
| `QUOTA_ROWS_FREE`, `QUOTA_ROWS_PAID` | no | Daily safety net for a signed-in Free and Pro account: postings served by searches plus one per `GET /v1/jobs/:id` (defaults 5,000 / 10,000). A detail opened with `?from=matches` for a job in the account's matches is not counted. The default feed (`GET /v1/jobs/default`, or `/v1/jobs` with no filters: the newest posting of each company, 200 at most) is public and never counted. Responses counted against an account are `Cache-Control: private`. |
| `QUOTA_FEED_FREE`, `QUOTA_FEED_PAID` | no | Full jobs `GET /v1/feed/jobs` serves per UTC day to a Free and a Pro account (defaults 3,000 / 30,000), separate from the browse quota. Tombstones are not counted. Logged once at 80%. |
| `QUOTA_SEO_ANON` | no | `GET /v1/seo/jobs/:id` pages per UTC day per client IP, a separate counter (default 3,000). The page carries a 600-character excerpt and a link, not the full posting. |
| `DB_POOL_MAX` | no | Postgres connections (default 20). |
| `TURNSTILE_SECRET` | for browsers | Cloudflare Turnstile secret `POST /v1/auth/session` verifies tokens against. Unset, that route answers `500` and no browser can get a reader token. |

Accounts, billing and AI are off until they are configured; each group is independent, and the full annotated list is in [.env.example](.env.example).

| Variable | Needed for | Purpose |
|---|---|---|
| `PUBLIC_API_URL`, `WEB_APP_URL` | accounts | This API's public base URL (the OAuth `redirect_uri` is built from it) and the web app to land on. |
| `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM` | email sign-in | `log` (default, writes the code to the log outside production) or `resend`. |
| `GOOGLE_CLIENT_ID`/`_SECRET`, `GITHUB_CLIENT_ID`/`_SECRET` | OAuth sign-in | Per provider; an unconfigured provider redirects back with `provider_unavailable` instead of failing. |
| `COOKIE_SECURE`, `COOKIE_SAMESITE` | accounts | Session cookie flags. `Secure` defaults to on when `NODE_ENV=production`. |
| `RAZORPAY_KEY_ID`/`_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_PLAN_PRO_INR_MONTH`/`_QUARTER`, `RAZORPAY_PLAN_BASIC_INR_MONTH` | billing | Checkout answers `503` until the keys, the webhook secret and that plan's id are set; `GET /v1/billing/plans` lists only plans with an id. See [Razorpay setup](#razorpay-setup). The yearly plan is no longer sold; a subscription already on it keeps renewing until cancelled. |
| `PRICE_INR_PRO_MONTHLY` (old `PRICE_INR_MONTHLY`), `PRICE_INR_PLUS_MONTHLY`, `PRICE_INR_QUARTERLY`, `LIST_PRICE_PLUS_PAISE`, `OFFER_PRICE_PLUS_PAISE`, `LIST_PRICE_PRO_PAISE`, `OFFER_PRICE_PRO_PAISE`, `OFFER_ACTIVE` | billing | Prices in rupees and paise, the whole amount charged (defaults: Plus list ₹199 / offer ₹149; Pro list ₹299 / offer ₹249; `OFFER_ACTIVE=true`; recurring `PRICE_INR_PRO_MONTHLY=299`, `PRICE_INR_PLUS_MONTHLY=199`; no GST: CareerAgent is not GST-registered). One-time pass orders are created at the current price from `pricing.ts`. |
| `GEMINI_API_KEYS` (or `GEMINI_API_KEY`) | the AI layer | Comma list of Gemini API keys, server-side only. Every key x model is a slot: requests take the first model in the chain with a live slot, round-robin across keys. A 429 or 5xx cools a slot down for its `Retry-After` (default 20 s); a per-day quota 429 exhausts it until midnight Pacific (Gemini's RPD reset), 3 429s in a row for an hour, both kept in Redis; a rejected key (400 `API_KEY_INVALID`, 401, 403) or an unknown model (404) is retired. Every slot used up: `503 {code:'ai_unavailable'}`. Keys in one Google Cloud project share that project's quota, so extra keys only add capacity from other projects; Google's terms apply to how many projects you run. Keys never reach a log (last 4 characters at most). |
| `GEMINI_MODELS` | the AI layer | The default chain (evaluate, drafts, tailoring, resume import), in preference order; default `gemini-3.5-flash-lite,gemini-3.1-flash-lite` (500 requests a day each on the free tier). `GEMINI_MODEL` and `GEMINI_MODEL_ANSWER` are no longer read. 2.5 Flash models run with thinking off; Gemini 3 models at their default (minimal) level. |
| `GEMINI_MODELS_ANSWER`, `GEMINI_API_KEYS_ANSWER` (or `GEMINI_API_KEY_ANSWER`) | the AI layer | The answer chain (`/v1/ai/draft-answer`, `/v1/ai/autofill-map`), default `gemma-4-26b-a4b-it,gemma-4-31b-it` (14,400 requests a day each on the free tier), followed by the default chain. Its own keys are optional (default: the default keys). A `gemma-*` model is called without JSON mode or a thinking budget; the reply's JSON is found inside a code fence or prose. **Free tier and user data:** on the Gemini API free tier Google may use the content sent (profile, resume text, postings, form labels) to improve its products, and human reviewers may read it. Running on it is the owner's informed choice during the beta, stated in the web app's privacy policy; a billing-enabled key ends it. |
| `AI_RPM_USER` | the AI layer | AI calls per user per minute (default 4). Over it: `429 {code:'ai_limit', scope:'minute', resets_at}`. Replaces `AI_RATE_LIMIT_PER_MIN`. |
| `AI_CREDITS_FREE`, `AI_CREDITS_PLUS`, `AI_CREDITS_PRO` (old name `AI_CREDITS_BASIC`), `AI_CREDIT_WEIGHTS` | the AI layer | One weighted pool of AI credits a month: Free `10` per calendar month (UTC), Plus `200`, Pro `400` per billing month; a 3-month period resets monthly. Each call spends its weight (JSON merged over `{"evaluate":0.5,"evaluate_bulk":2,"draft":0.5,"tailor":3,"resume_import":0.5,"answer":0.25}`; multiples of 0.25, stored in quarter-credits): `evaluate` one job scored, `evaluate_bulk` 2..20 jobs in one call (flat, per call), `draft` a cover letter or cold email, `tailor` a tailored resume (its AI chat turns, `POST /v1/ai/resume-chat`, are free), `answer` a `/v1/ai/draft-answer` call or an `/v1/ai/autofill-map` call that reaches the model (EEO and cached labels are free). Short: `402 out_of_credits` with `{needed, left, resetsAt}` and an upgrade hint below Pro. A plan at `0` is `403 upgrade_required`. The daily caps, token caps and budget pause still apply under it; background matching stays Pro-only with its own daily allowance. Replaces `AI_MONTHLY_FREE`/`_PAID` and `FREE_MONTHLY_CREDITS`, which are no longer read. |
| `REFERRAL_CREDITS`, `REFERRAL_BONUS_DAYS`, `REFERRAL_MONTHLY_CAP` | referrals | "Give 20, get 20" (`GET /v1/referrals`, `POST /v1/referrals/claim`): a friend who signs up through `https://careeragent.fyi/?ref=<code>` earns both sides `REFERRAL_CREDITS` (default `20`) bonus AI credits that do not reset monthly and expire after `REFERRAL_BONUS_DAYS` (default `60`). Spent after the monthly pool, earliest expiry first; refunds go back where they came from. Rewarded only when the referee's email is verified, the account is under 24 h old, it is not the referrer (user id, or email without `+tags` and Gmail dots), its sign-up IP hash is not one of the referrer's session IP hashes, and the referrer is under `REFERRAL_MONTHLY_CAP` (default `10`) rewarded referrals per UTC calendar month; otherwise recorded as `rejected` or `capped`. |
| `AI_MONTHLY_TOKENS_FREE`, `AI_MONTHLY_TOKENS_PAID` | the AI layer | Tokens (in + out) per user per UTC month from the `ai_requests` log, background matching excluded (defaults 1,500,000 / 10,000,000). Over it: `429 ... scope:'month'`. |
| `AI_DAILY_BUDGET_USD` | the AI layer | Global daily spend estimate (logged tokens x model prices, default 10). Past it, everything but Pro users' own requests (Free users, the match cron) answers `503 {code:'ai_paused'}`; past twice it, everything does. One admin alert per level per day. |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION` | resumes, documents | S3-compatible storage (Cloudflare R2: `https://<account>.r2.cloudflarestorage.com`, region `auto`, the default). Unset: files go to local disk under `STORAGE_DIR` (default `./.data/storage`). |
| `FILE_ENC_KEY` | resumes, documents | AES-256-GCM key for stored files, base64 of 32 bytes (`openssl rand -base64 32`). Required in production; changing it makes every stored file unreadable. |
| `RESUME_LIMIT_PAID`, `RESUME_MAX_BYTES` | resumes | Stored base resumes per account (default 10 on every plan; PDF, .docx, .txt/.md or .tex) and the largest file accepted (default 2097152). |
| `LATEX_URL`, `LATEX_LOCAL`, `FONT_PATH` | resume | The LaTeX sandbox container users' own .tex resumes compile in (`docker build --target latex`, the `latex` service in docker-compose.yml; unset: 503). `LATEX_LOCAL=1` compiles in-process instead, for tests and development only. `FONT_PATH`: extra fonts for the Typst templates (the image sets it). |
| `DOCS_KEEP_FREE`, `DOCS_KEEP_PAID`, `DOCS_TTL_DAYS` | documents | Generated documents kept per account, newest first (defaults 5 / 30), and their lifetime (default 90 days; pruned by `POST /v1/cron/match`). |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | web push | Keys from `npx web-push generate-vapid-keys`; the subject is a `mailto:` or `https:` URL. Unset: `GET /v1/push/key` answers `{publicKey:null}` and nothing is sent. |
| `TELEGRAM_ALERTS_BOT_TOKEN`, `TELEGRAM_ALERTS_BOT_USERNAME` | Telegram alerts | The match-alerts bot from @BotFather (its token, and its username without `@`), separate from the admin `TELEGRAM_BOT_TOKEN`. Unset: `POST /v1/telegram/link` answers `503` and nothing is sent. See [Telegram alerts](#telegram-alerts-pro). |
| `TELEGRAM_WEBHOOK_SECRET` | Telegram alerts | Random, 1–256 of `A-Z a-z 0-9 _ -` (`openssl rand -hex 32`). The webhook's path segment and the `secret_token` given to `setWebhook`. Unset: the webhook answers `404`. |
| `EXTENSION_STORE_URL`, `EXTENSION_ID`, `EXTENSION_VERSION` | the web app | What `GET /v1/config` tells the web app: the Chrome Web Store listing (left out while unset; the web then says "Coming soon"), the extension id (default `flinemhgajjplodcfjnplecffnilcnoi`) and, optionally, the released version. |

### 2. Boot the Servers
```bash
docker compose pull
docker compose up -d
```
There is no database step. On every boot the API brings the schema up to date before it starts listening: an empty database gets `schema.sql`, an existing one gets whichever files under [migrations/](migrations/) it has not applied yet (tracked in the `schema_migrations` table). A migration that fails stops the boot and leaves the database unchanged.

### 3. Expose the API
`api` publishes no host port on purpose (see the comment in `docker-compose.yml`) — put a reverse proxy of your choice in front of it (nginx, Caddy, a tunneling service), added as its own service on `db-network` and pointed at `api:3000`. Set `TRUSTED_IP_HEADER` to the header that proxy sets with the real client IP. Without it, rate limiting is off and every client behind the proxy counts as the same reporter.

### Razorpay setup
1. **Plans** (Subscriptions → Plans), at the price itself (no GST is charged), since Razorpay charges the plan as is:

   | Plan | Period | Interval | Amount | Env |
   |---|---|---|---|---|
   | Pro monthly (renewing; optional, the web sells the one-time pass) | `monthly` | `1` | `PRICE_INR_PRO_MONTHLY` x 100 paise | `RAZORPAY_PLAN_PRO_INR_MONTH` |

   A plan cannot be edited: for a new price, create a new plan and change both its env and `PRICE_INR_*`.
   Note: One-time 30-day passes (`mode: 'once'`) are created as one-time Razorpay orders with the dynamic amount decided by `pricing.ts` (Plus: ₹149 offer / ₹199 list; Pro: ₹249 offer / ₹299 list). No Razorpay plan IDs are needed for one-time passes.
2. **Webhook** (Account & Settings → Webhooks) to `https://<api>/v1/billing/webhooks/razorpay`, its secret in `RAZORPAY_WEBHOOK_SECRET`, with these events: `subscription.activated`, `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.paused`, `subscription.resumed`, `subscription.cancelled`, `subscription.completed`, `subscription.updated` (applies a plan changed at Razorpay), `payment.captured` and `order.paid` (one-time payments whose confirm never arrived), `payment.failed`, `refund.processed`, `invoice.paid`.
3. **Cron**: `CRON_TOKEN` and the daily reconcile below.

An unpaid checkout expires at Razorpay after 30 minutes. A user who cancels keeps their plan to the end of the period and subscribes again after it; there is no resume, because Razorpay cannot undo a cancellation. A one-time payment (`mode: 'once'`) is a subscriptions row with `once = TRUE`, the order id as `provider_subscription_id` and `cancel_at_period_end = TRUE`: it is never renewed, cancelled at the provider or reconciled, and the user is Free again when its month (or 3 months) ends. A full refund ends it at once.

### Billing reconcile (cron)
Razorpay webhooks are the source of truth for subscription state, but one can be missed or arrive out of order, which would leave a paying user on `past_due` or Free. It is also what cancels a deleted account's subscription when the provider was unreachable at the time (an account deletion marks it deleted anyway rather than refusing), so with billing enabled this is not optional. Run the reconcile once a day — it re-checks every subscription that is not canceled against Razorpay (unpaid checkouts only in their first two days, after the paying ones) and re-applies its status, writing nothing when the two already agree:
```bash
curl -fsS -X POST -H "x-cron-token: $CRON_TOKEN" https://<api>/v1/billing/reconcile
# -> {"checked":12,"updated":1,"failed":0}
```

### Background matching and the digest (cron)
Hosted users get matches without an open browser tab. `POST /v1/cron/match` scores, for each Pro user with a `/v1/profile`, the best-ranked active jobs they have no score for yet (see [Two-stage ranking](#two-stage-ranking-pgvector) below; without pgvector: the jobs from the last 3 days whose title matches a target role, no exclude in title or company, in their country if set). It uses the same prompt as `POST /v1/ai/evaluate` but not the monthly AI credits: each user gets `MATCH_DAILY_PER_USER` (default 40) scored jobs per UTC day, counted from the stored scores, and at most `MATCH_MAX_PER_USER` (default 50) per run. Re-running it is safe: a scored job is never scored again, and the route answers `202` at once and runs in the background; a call while a run is going answers `202 {"status":"already_running"}` and starts nothing (Redis lock `lock:cron:match`, TTL 3 h, plus a Postgres advisory lock); progress and counts are in the logs. Each run also deletes scores older than 90 days and generated documents past `DOCS_TTL_DAYS` or their plan's `DOCS_KEEP_*`, and sends each user with `push_enabled` one web push listing the run's new scores at or above `min_score`. The match calls count toward `AI_DAILY_BUDGET_USD`, and a run stops scoring once it is spent. Linked Telegram chats get the same text as the push after the run (see [Telegram alerts](#telegram-alerts-pro)). `POST /v1/cron/digest` sends each Pro user who turned `digest_enabled` on (it is off by default) one email listing their unemailed matches at or above `min_score`, and marks them emailed: every run for `digest_frequency: daily`, and for `weekly` (the default) only the run on their `digest_weekday` (UTC), Monday when unset. Each email has a one-click unsubscribe (`List-Unsubscribe`). Users emailed longest ago go first, so a run that stops at its cap defers the most recently emailed, and their matches wait for the next run. Digests send at most `DIGEST_DAILY_LIMIT` a day (default 50), so sign-in codes always have the rest. Run the match every 4–6 hours (more often only spends the daily allowance earlier in the day) and the digest once a day:
```bash
curl -fsS -X POST -H "x-cron-token: $CRON_TOKEN" https://<api>/v1/cron/embed   # first: see below
# -> {"vector":true,"profiles":2,"jobs":1840,"pruned":310}
curl -fsS -X POST -H "x-cron-token: $CRON_TOKEN" https://<api>/v1/cron/match
# -> {"users":3,"scored":41,"skipped":1}
curl -fsS -X POST -H "x-cron-token: $CRON_TOKEN" https://<api>/v1/cron/digest
# -> {"users":2,"sent":2,"failed":0,"deferred":0}
```

### Instant alerts (cron)
Pro users with Telegram alerts or web push enabled receive notifications when new matching jobs arrive. `POST /v1/cron/alerts` runs a cheap alert pass: for each Pro user with alerts enabled, it fetches stage 1 candidate matches created since the user's `last_alert_at`, filters to jobs with estimated score at or above `min_score`, and sends up to 10 alerts per user via Telegram and/or web push. No LLM calls are made in this pass. Run frequently (e.g. every minute or every 5 minutes):
```bash
curl -fsS -X POST -H "x-cron-token: $CRON_TOKEN" https://<api>/v1/cron/alerts
# -> {"users":3,"alerts_sent":12,"skipped":0}
```
```crontab
* * * * * curl -s -X POST -H "x-cron-token: $CRON_TOKEN" http://127.0.0.1:3000/v1/cron/alerts >/dev/null 2>&1
```

### Deleted accounts (cron)
An account deletion (the admin area only; users have no self-serve delete) ends access immediately: every session goes, node and extension tokens, the OAuth identity and every signed-in route refuse the user (`users.deleted_at`), the crons above skip them, any subscription is cancelled, and the email column becomes `deleted+<id>@invalid` (the original is kept encrypted in `deleted_email`) so the same address can open a brand-new account. The rows themselves stay for 90 days, for fraud and billing checks only. `POST /v1/cron/purge-deleted` hard-deletes every account past that: stored files first, then the user row, and `ON DELETE CASCADE` takes the rest; invoices and subscriptions detach. Run it once a day:
```bash
curl -fsS -X POST -H "x-cron-token: $CRON_TOKEN" https://<api>/v1/cron/purge-deleted
# -> {"purged":1}
```
```crontab
15 3 * * * curl -fsS -X POST -H "x-cron-token: $CRON_TOKEN" https://<api>/v1/cron/purge-deleted >/dev/null
```

### Telegram alerts (Pro)
Pro users can get the match push in Telegram too. Owner setup, once:
1. In Telegram, message [@BotFather](https://t.me/BotFather): `/newbot`, pick a name and a username ending in `bot` (e.g. `CareerAgentAlertsBot`). Keep the token it gives you. Optionally `/setdescription` and `/setuserpic`.
2. Set, and redeploy:
   ```bash
   TELEGRAM_ALERTS_BOT_TOKEN=123456:ABC...        # from BotFather
   TELEGRAM_ALERTS_BOT_USERNAME=CareerAgentAlertsBot
   TELEGRAM_WEBHOOK_SECRET=$(openssl rand -hex 32)
   ```
3. Point the bot at the API (once; again only if the URL or secret changes):
   ```bash
   curl -fsS "https://api.telegram.org/bot$TELEGRAM_ALERTS_BOT_TOKEN/setWebhook" \
     -d "url=$PUBLIC_API_URL/v1/telegram/webhook/$TELEGRAM_WEBHOOK_SECRET" \
     -d "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
     -d 'allowed_updates=["message"]' -d drop_pending_updates=true
   # -> {"ok":true,"result":true,"description":"Webhook was set"}
   curl -fsS "https://api.telegram.org/bot$TELEGRAM_ALERTS_BOT_TOKEN/getWebhookInfo"   # check: pending_update_count, last_error_message
   ```
The web app's Settings › Notifications calls `POST /v1/telegram/link` and opens the `t.me` link; the user taps Start, and the `/start <code>` the webhook receives links that chat (`telegram_links`, deleted with the account). `/stop` in the chat or Disconnect unlinks it. After each match run the API sends each linked Pro user one message, one at a time at about 25 a second (Telegram allows about 30); a `403` (the user blocked the bot) unlinks the chat. Replies to `/start` and `/stop` go back in the webhook's own answer.

### Two-stage ranking (pgvector)
Scoring every job for every user with the model would cost a call per pair, so matching runs in two stages:

1. **Stage 1, no AI.** SQL hard filters first: active and not flagged, no exclude in the title or company, `work_mode`, `open_to` (else `preferred_cities` and `country`), and the experience band: a job is dropped when it asks for more than the profile's `total_yoe` + 2 years (`fresher` counts as 0) or tops out below `total_yoe` − 2; a job or profile without years passes. The years are the AI's `structured_metadata.yoe_min`/`yoe_max`, or the seeder's rule-based `structured_metadata.rules` when the AI gave none. Every signed-in user has a stored ranking (Free and Plus score about 5,000 skill and title candidates, Pro every job in scope; see [docs/RANKING.md](docs/RANKING.md)): `src/saas/rank-store.ts` documents it, `rank-worker.ts` scores in a dedicated Node `worker_thread` with its own Postgres connection (base score from columns first, `job_embeddings` read only for jobs that clear the floor), and `rank-build.ts` runs one build at a time plus an incremental pass for new jobs. Rows go to `user_rank_scores` under a new version and `user_rank_state.version` flips when the build is complete, so the previous list is served meanwhile. `POST /v1/matches/rank-all` queues or confirms the build, `GET /v1/matches/rank-all/status` reports `{ state, scanned, total_estimate }`; once ready, `GET /v1/matches/candidates` reads the store (mode `exact`) under the request's filters. While no version is ready, the default feed stays on the fast hybrid path below. Two retrievals over the whole corpus (no date lookback), each fetching up to `min((offset + limit) * 4, 1000)` jobs: **keyword**, full-text search (`jobs.search_tsv`) on the profile's target roles OR skills ordered by `ts_rank_cd`, works without vectors; and **vector** (only with pgvector and an embedding of the current profile), nearest by cosine similarity (`<=>`, HNSW with an iterative scan). The union is scored with the estimated match (`src/saas/matchscore.ts`: 50% the share of the job's skills, from `tech_stack`, `required_skills` and `rules.skills`, the profile has, 30% title against target roles, 20% experience, plus up to 10 points for embedding similarity), sorted best first, then de-duplicated and capped at `MATCH_MAX_PER_COMPANY` per employer. The best `MATCH_STAGE1_K` (default 200) go to stage 2. `GET /v1/matches/candidates` takes `q`, `company`, `country`, `workplace_type`, `posted_within_days`, `limit` (default 50, max 200) and `offset` (max 1000) and answers `{ mode: 'exact'|'hybrid'|'vector'|'keyword', has_more, candidates }`; `POST /v1/matches/estimate` (`{ job_ids }`, 1 to 100) returns the same estimate fields for given jobs.
2. **Stage 2.** The existing LLM score (`POST /v1/ai/evaluate`'s prompt) for the best `MATCH_STAGE2_N` (default 30) of them the user has no score for yet, within `MATCH_MAX_PER_USER` and the daily `MATCH_DAILY_PER_USER`. `GET /v1/matches` is unchanged; `GET /v1/matches/candidates` serves stage 1 directly so the UI can show likely matches before any score exists.

**Embeddings.** `POST /v1/cron/embed` embeds, with `gemini-embedding-2` at 768 dimensions (`outputDimensionality`), 100 texts per `batchEmbedContents` call: first every profile whose text (target roles, headline, skills, summary, and a bounded 2,000-character resume excerpt) changed since its embedding, then active jobs that have none or whose title, company, location or `content_hash` changed, newest first, up to `EMBED_DAILY_MAX` a UTC day. A job is embedded as its title, company, location and the first 1,500 characters of its description (just the title and company when it has none). It also deletes the embeddings of jobs that are no longer active. Each call is logged in `ai_requests` as feature `embed` (no user, tokens estimated at 4 characters each, priced at $0.20 per 1M input tokens) so it counts toward `AI_DAILY_BUDGET_USD`, and the run stops once that is spent. Run it before each match run (same schedule). A user whose profile has no embedding yet, or changed since, and every user on a server without pgvector, gets the keyword path instead: title matches a target role, from the last 3 days, ranked by `ts_rank_cd` of their skills over the posting, then newest first.

**Costs** (Gemini API price list as of October 2026: `gemini-embedding-2` text input $0.20 per 1M tokens, $0.10 in batch mode; free tier available). A job is at most about 1,600 characters, so about 400 tokens, and a profile about 600:

| What | Tokens | Cost |
|---|---|---|
| 500,000 jobs, embedded once | about 200M | about $40 (about $20 if moved to the batch API) |
| New or changed jobs after that | about 400 per job | $0.08 per 1,000 jobs; 25,000 a day is about $2 a day |
| 10,000 profiles, once | about 6M | about $1.20, then only when a profile changes |
| The `EMBED_DAILY_MAX` ceiling (50,000 jobs) | about 20M a day | about $4 a day |

At the default cap a 500,000-job backfill takes 10 days and spends about $4 of the $10 default `AI_DAILY_BUDGET_USD` each day; past the budget, background matching pauses as well, so raise the budget (or the cap) deliberately for a faster backfill.

**Storage**, measured on pgvector 0.8 with 20,000 768-dimension rows: about 4.2 KB per job in the table (the vector is stored out of line in TOAST) and 4.1 KB in the HNSW index, so about 8.4 KB per job: **about 4.2 GB for 500,000 jobs** (about 2.1 GB table, 2.05 GB index), plus about 45 MB for 10,000 profiles. Expired jobs are pruned, so this follows the active index, not its history. `halfvec(768)` would roughly halve both if it is ever needed.

**Without pgvector** nothing breaks. Migration `0018` creates the extension and the two tables only when the server has pgvector (`ensure_vector_schema()`, called again on every boot), `POST /v1/cron/embed` answers `{"vector":false,...}` and does nothing, and matching stays on the keyword path.

**Moving the database to pgvector.** `postgres:16-alpine` has no pgvector. Swap the `postgres` service's image for `pgvector/pgvector:pg16`: the same PostgreSQL major version and the same data directory (`/var/lib/postgresql/data`), so it starts on the existing volume with no dump or restore. One step is not optional: the alpine image sorts text with musl and the pgvector image (Debian) with glibc, and they order strings differently (`Stripe` and `stripe` swap places, as does `_x` against letters), so every index on a text column built under alpine is out of order under glibc. Rebuild them once, right after the first boot on the new image and before traffic:
```bash
docker compose stop api                      # nothing writes while the indexes are rebuilt
# docker-compose.yml: image: postgres:16-alpine  ->  image: pgvector/pgvector:pg16
docker compose up -d postgres
docker compose exec postgres psql -U careeragent -d careeragent -c 'REINDEX DATABASE careeragent'
docker compose exec postgres psql -U careeragent -d careeragent -c 'ALTER DATABASE careeragent REFRESH COLLATION VERSION'
docker compose up -d api                     # the boot creates the vector extension and tables
```
`CREATE EXTENSION vector` needs a superuser or the database owner (the compose file's `careeragent` user owns the database). If the API's role cannot create it, run `CREATE EXTENSION vector;` once as a superuser; the next boot creates the tables. The first `POST /v1/cron/embed` runs then start the backfill.

### Admin alerts and moderation
Set `DISCORD_WEBHOOK_URL`, or `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`, or all three. When a job reaches three distinct reporters it is hidden from search and one message is sent to each configured channel with the job, its id, and each report's reason. Use a private channel: the messages contain reporter-written text, and the webhook URL lets anyone who has it post. Restoring or expiring the job is a one-line SQL statement — see [docs/DATABASE_QUERIES.md](docs/DATABASE_QUERIES.md).

## Local Development

### 1. Install Dependencies
```bash
npm install
```

### 2. Set up local services
You need PostgreSQL and Redis. The easiest way is to start just those two from the compose file:
```bash
docker compose up -d postgres redis
```
Point `DATABASE_URL`/`REDIS_URL` in `.env` at `localhost`. Nothing sets `TRUSTED_IP_HEADER` locally, so requests are not rate-limited.

### 3. Run the development server
```bash
npm run dev
```
The server applies the schema and starts via `tsx` on port `3000`.

### 4. Run Tests
```bash
npm test
```
The suite runs real requests against a real Postgres and Redis, and **drops and recreates the `public` schema of whatever `DATABASE_URL` points at** (default: the `postgres` database on localhost). Use a throwaway database (see [AGENTS.md](AGENTS.md)); `npx vitest run -c vitest.pure.config.ts` needs none.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for the PR workflow, what needs to stay in sync (docs, migrations), and how to report a bug or a security issue.

## Security & Architecture Notes

* **Network Isolation**: The API talks to Postgres and Redis over an isolated internal `db-network`.
* **Exposing the API**: `api` has no published host port — the reverse proxy you add is meant to be the only path in. This is load-bearing: the app trusts the header named by `TRUSTED_IP_HEADER` for rate limiting and for telling reporters apart, which is only safe because nothing else can reach the container directly. Don't add a `ports:` mapping onto `api` without reconsidering it.
* **Client identity**: an IPv4 address is one client; an IPv6 address counts as its /64, since one subscriber controls that whole range. Stored hashes are HMAC-SHA256 keyed by `IP_SALT`.
* **Rate limits**: a blanket per-client limit on every route, tighter budgets on the write routes (for example 10 reports a minute). If Redis is unreachable, rate limiting is skipped rather than failing requests; `/health` then reports `degraded`.
* **Cloning**: the search depth cap and page size slow bulk copying but do not prevent it — when a Turnstile challenge is all it takes to read, nothing can. The effective control is the per-client request rate at your proxy.
* **Read-volume alerts**: when one client makes 2,000 job-detail or 3,000 search requests within 24 hours, the admin channels get one message with a hash of the client and a request id (the address is in the API's logs under that id). Nothing is blocked; the thresholds are `READ_ALERTS` in `src/app.ts`.
* **Reporting a vulnerability**: please don't open a public issue — see [CONTRIBUTING.md](CONTRIBUTING.md#reporting-a-security-issue).

## License

[AGPL-3.0](LICENSE). If you run a modified version as a network service, offer its source to its users.
