# Self-host mode (`SELFHOST=1`)

The same API, run by one person on their own machine (compose lives in the front-door repo,
https://github.com/koteshrv/career-agent). Everything below is behind `SELFHOST=1`; the hosted API is unchanged.
Code: `src/selfhost/` (env, guards, auth, state, routes, telemetry), the AI layer `src/ai/`.

## Image

`docker build --target selfhost -t ghcr.io/koteshrv/career-agent-api:selfhost .` (always name the target: the last
stage is the hosted LaTeX worker; `selfhost` sits before it so even the legacy builder skips TeX Live). It sets `SELFHOST=1`, runs as `node`, keeps
its secrets and uploads in the `/data` volume (created node-owned before `VOLUME`), has a `/health` healthcheck and
Typst for resume PDFs. The LaTeX sandbox is not included (`POST /v1/resume/render-latex` answers 503).

## Environment

| var | default | meaning |
|---|---|---|
| `SELFHOST` | `1` in the image | turns everything here on |
| `DATABASE_URL`, `REDIS_URL` | required | Postgres 16 with pgvector; Redis for rate limits |
| `SELFHOST_DATA_DIR` | `/data` | where `secret` and `token` are generated once (0600) and files are stored (`storage/`) |
| `SELFHOST_SECRET` | `/data/secret` | >= 32 chars. Seals the stored AI key (AES-256-GCM) and derives `IP_SALT`, `JWT_SECRET`, `FILE_ENC_KEY` (each only when unset) |
| `SELFHOST_TOKEN` | `/data/token` | `cas_...`; the extension/script bearer token. Set here, it cannot be rotated from the UI (409 `token_from_env`) |
| `SELFHOST_PASSWORD` | unset | when set, `POST /v1/selfhost/login` needs it. Unset, login and the Bearer token are accepted only from this computer (see Auth). Required when `ALLOWED_HOSTS` names a non-loopback host (boot refuses otherwise) |
| `ALLOWED_HOSTS` | `localhost,127.0.0.1` | Host header names served (any port); anything else gets 421 (DNS-rebinding guard), `/health` included: a proxy must forward the browser's Host |
| `EXTENSION_ID` | `plkniphjimejobodnkckdjndalimcicp` | the only `chrome-extension://` Origin accepted |
| `TELEMETRY` | `on` | `off` stops the weekly heartbeat |
| `TRUSTED_IP_HEADER` | `x-real-ip` | the client address the web's nginx forwards; the api is reachable only through it (no published port) |
| `MEILI_URL` | unset | optional; without it free-text search uses Postgres full text (`search_tsv`); sector search needs Meilisearch |

## Auth

- One user, `00000000-0000-4000-8000-000000000001` / `local@selfhost.invalid`, created at boot. Pro, active, every
  entitlement, `selfhost: true`, `unlimited: true` in the session (`GET /v1/session` and `GET /v1/auth/session`).
  Credits are never reserved (`meter`, `reserve`), caps (`capBlock`, `blockedByCaps`, `aiPaused`) and search quotas
  (`principalFor`) are skipped. The index routes need no reader JWT.
- Browser: `POST /v1/selfhost/login` (`{password?}`) sets the `ca_session` cookie (HttpOnly, SameSite=Strict, not Secure:
  plain http on localhost). 401 `invalid_password`; 20 failures per client (X-Real-IP) in 10 minutes give 429. The
  counter is in the api's memory, so a Redis outage never turns it off (one api process).
- No `SELFHOST_PASSWORD`: login and the Bearer token are accepted only from loopback or a gateway of the api's Docker
  networks (where a browser on the host appears through the published port); any other client gets 403
  `password_required` ("set SELFHOST_PASSWORD"). This holds even if the port is published to the LAN by mistake.
  **Docker Desktop (macOS/Windows), rootless Docker and some VPNs** show every client as coming from the VM or proxy
  gateway, so this check cannot tell your browser from a LAN peer there: set `SELFHOST_PASSWORD` on those hosts, and on
  any shared or multi-user machine (every local process can reach `127.0.0.1:8080`).
- Extension and scripts: `Authorization: Bearer cas_...` on every route that takes a signed-in user (constant-time
  compare; wrong tokens count as failures too).
- Every POST/PUT/PATCH/DELETE, on any route: with the cookie the `Origin` must be the page's own (same host:port as
  `Host`); with a bearer token no `Origin` or `chrome-extension://<EXTENSION_ID>`. Else 403 `csrf`.
- Not mounted (404): `/v1/auth/*` except `GET /v1/auth/session`, billing, pricing, referrals, admin, cron, email,
  digest, Telegram, web push, node tokens, `DELETE /v1/account`, `/v1/telemetry/selfhost` (`blockedInSelfhost`,
  matched on the percent-decoded path with `\` and `//` folded and case ignored, so `/v1/%61uth/...` or `/v1/Admin` is 404 too).

## Routes (`/v1/selfhost/*`, all need the cookie or the token)

| route | body / answer |
|---|---|
| `GET status` | `{version, ai:{kind,model,configured}, crawler:{state, progress, last_run_at, next_run_at, every_hours, boards_selected, jobs_active}, extension:{token_hint}, telemetry}`; `state` is `running` for an unfinished run under 6 h, a waiting crawl request (under 10 min) or a live progress, `error` for an older unfinished one or a finished run with errors and no jobs seen. `progress` (`src/selfhost/progress.ts`) is null or `{phase: queued\|loading_catalog\|fetching_listings\|fetching_descriptions\|saving\|expiring, run_id, started_at, updated_at, boards_total, boards_done, current:[{company, provider, phase, since, jobs, pages_done, pages_total}], jobs_seen, jobs_new, jobs_expired, errors, events:[{at, text}]}`, rebuilt from an allowlist out of the crawler's `selfhost_state.crawl_progress`; stale (no update for 60 s) and no running run = null |
| `GET ai` / `PUT ai` | `{kind, base_url, model, has_key}`; PUT `{kind, base_url?, model?, api_key?}` (cookie only; validated by `src/ai` `saveAiConfig`; an omitted key is kept only while kind and the base_url origin stay the same, else dropped; `''` clears). The key is sealed with AAD `kind\|origin(base_url)`, so a row re-pointed in the database reads as no key |
| `POST ai/test` | `{ok, ms, error?}` |
| `GET ai/bridge` / `POST ai/bridge` | `{found, version, base_url, models, key_ok}`: is the CLI bridge running on this computer? Probes only the fixed `http://host.docker.internal:8765` (`src/selfhost/bridge.ts`; nothing in the request picks the target). `/v1/models` is read with the saved key when the saved provider is the bridge, or POST `{api_key}` (a key just pasted) |
| `GET token` / `POST token/rotate` | `{token}`; cookie only (a bearer gets 403 `cookie_only`) |
| `GET boards` | `?q&country&provider&domain&selected&limit(<=200)&cursor` -> `{rows, selected, total, next_cursor}`, ordered by company, id |
| `GET boards/presets` | `[{id, label, description?, count}]` from `selfhost_state.presets` (written by the crawler), else counted from catalog `extra->'presets'` |
| `PUT boards` | `{select?, unselect?, preset?}` (ids are catalog ids, <= 5000) -> `{selected}` |
| `POST crawl` | `{board_ids?}` -> 202 `{request_id}` (a `selfhost_crawl_requests` row the crawler claims) |
| `GET crawl/runs` | the last 20 runs, newest first, a running one with `finished_at: null` |
| `PUT schedule` | `{every_hours: 0, 3, 6, 12 or 24}` (0 = manual only) |
| `GET enrichment` / `PUT enrichment` | `{enrich:{enabled, batch_size, daily_cap, scope}, embed:{enabled, kind, base_url, model, has_key, dims}, status}`; PUT `{enrich?:{...}, embed?:{enabled?, kind?: same\|gemini\|openai_compat\|ollama, base_url?, model?, api_key?}}` (cookie only; the embedding key follows the AI key rule: sealed with AAD `kind\|origin`, kept only for the same kind and origin, `''` clears) |
| `POST enrichment/run` | 202: clears a back-off or pause and runs now |
| `POST embeddings/test` | `{ok, ms, model?, dims?, error?}`: embeds one line with the saved settings |

## Tables and state (migration 0093)

`selfhost_catalog` and `selfhost_crawl_runs` are written by the crawler; `selfhost_boards`, `selfhost_crawl_requests`
and `selfhost_state` by the API. `selfhost_state` keys: `install_id`, `schema_ready` (set after every boot's migrate;
the crawler waits for it), `schedule` (`{"every_hours": N}`, default 12), `ai` (`{kind, base_url, model, key_enc}`),
`telemetry_last_sent`, `presets` (crawler), `crawl_progress` (crawler), `enrich` (`{enabled, batch_size, daily_cap,
scope}`), `embed` (`{enabled, kind, base_url, model, key_enc}`). A job's board is
`jobs.structured_metadata.selfhost_board`. No migration was added for enrichment or embeddings: the settings are
`selfhost_state` keys, the enrichment marker is `structured_metadata.enriched_at`, and vectors use `job_embeddings` /
`profile_embeddings` (the next free self-host migration number is still 0096).

## For you stays current (`src/selfhost/rankFresh.ts`)

The hosted API rebuilds a user's stored For you list on profile edits; its incremental pass only adds jobs newer than
its cursor. A self-host install has no cron, its catalog grows from nothing to thousands of jobs in its first crawls,
and enrichment changes the skills and category of jobs already scored. So at boot, every 60 s (which notices a
finished crawl run) and after each enrichment batch, the API counts active jobs whose `updated_at` (bumped by the jobs
trigger only on a real change) is newer than the served build's start (less `RANK_LAG_S`), and queues the build again:
at once when 20 or more jobs (`RANK_REBUILD_JOBS`) or 10% of the last scan changed, or when the list is small (under 500
jobs scanned: a rebuild is cheap, and the first crawl of a fresh install must show up at once); otherwise no sooner
than `RANK_MIN_GAP_S` (600 s) after the last build started. A build skips jobs younger than `RANK_LAG_S` (self-host
default 15 s, hosted 120 s) and the next check counts them as changed, so they join in the following rebuild. The old
list is served meanwhile and the rank status says `refreshing` (in self-host a same-profile rebuild counts as a
refresh), so the web shows "Ranking in progress" instead of an empty list.

## Enrichment and embeddings (optional, both off by default)

`src/selfhost/enrich.ts`, one background loop in the API (every 60 s, after a settings change, and on
`POST enrichment/run`; advisory lock 727277), never in the request path of search or the crawler.

- Enrichment: claims `batch_size` (default 20) active jobs without `structured_metadata.enriched_at`, newest first, in
  `scope` (`profile`: titles matching the profile's target roles, none when it has no roles; `all`: every new job),
  and makes one AI call per job (the configured AI provider, `AI_CONCURRENCY` at a time). It stops at `daily_cap`
  (default 200) jobs per UTC day, so a big crawl cannot spend a paid key; backs off on a 429 (1, 2, 5, 15, 30 min);
  pauses on a rejected key or unknown model until the settings change. A job whose answer had no field is tried 3
  times (`enrich_attempts`). The result is merged into `structured_metadata` with `schema_version: 2`, so the
  crawler's re-listing keeps it and the jobs trigger fills `job_category`, `skills`, `cities`, `seniority`, `yoe_*`,
  which search filters and ranking already read (unenriched jobs fall back to their text). Pending work is read from
  the jobs table, so a restart resumes by itself.
- Embeddings: see docs/AI_PROVIDERS.md. Run after enrichment in the same loop.
- `GET status` `enrichment`: `{enabled, daily_cap, batch_size, scope, pending, done_today, needs_roles, embed_enabled,
  embed_pending, progress, problem}`; `progress` is `{phase: enriching|embedding|waiting|paused, started_at, done,
  total, tokens_in, tokens_out, backoff_until, errors:[{at, text}]}` or null.

## Schema baseline

An empty database gets `schema.selfhost.sql`: `schema.sql` with every migration replayed on pgvector, dumped
(`scripts/selfhost-baseline.sh`; its `-- baseline-through:` line names the last migration in it, later ones run as
usual). Re-run the script after adding a migration, before a self-host release; `test/selfhost-baseline.test.ts`
checks it builds the same tables, columns, indexes, functions and seed rows as the replay. Migration 0094 qualifies
the function calls in `company_key()`, so `pg_dump`/restore (empty `search_path`) work on any CareerAgent database.

## Telemetry

Once a week (first check 10 minutes after boot) the install POSTs to `https://api.careeragent.fyi/v1/telemetry/selfhost`
exactly: `install_id` (a random UUID made at first boot), `version`, `ai_kind`, `boards_selected`, `jobs_active`,
`runs_7d`. No content, no names, no URLs. `TELEMETRY=off` disables it. The hosted receiver validates the body
(extra fields dropped), allows 10 a client address an hour, and stores one `product_events` row
`selfhost_heartbeat` with the install id as `visitor_id`; no IP or location is kept.

## Backups

`pg_dump` of the database plus the `/data` volume (the secret is needed to read the stored AI key and files).
