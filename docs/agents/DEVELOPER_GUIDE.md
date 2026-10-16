# Backend Developer Instructions

This document provides focused instructions for AI agents modifying the `career-agent` backend.
See `CAREERAGENT_MANUAL.md` for a complete system overview.

## 1. Adding a New Scraper Target

Every target in `providers.json` is dispatched the same way, via
`backend/services/universal_api.py` → `node sources/bridge.mjs` →
`sources/providers/*.mjs`. There is no Playwright and no per-vendor
Python scraper module — job pulling is zero-token HTTP, in the `.mjs` layer.

### A. The target already matches a known ATS vendor
Most companies run on a handful of ATS platforms CareerAgent already has a
provider for (Greenhouse, Lever, Ashby, SmartRecruiters, Oracle Cloud,
Workday, IBM's own careers API, Amazon's, ...). Check first:

```bash
node -e "
import('./sources/providers/_registry.mjs').then(async ({loadProviders, resolveProvider}) => {
  const providers = await loadProviders('./sources/providers');
  console.log(resolveProvider({careers_url: 'PASTE_THE_CAREERS_URL_HERE'}, providers));
});
"
```

If it prints a match, just add the `providers.json` entry — `careers_url` alone
is often enough (`detect()` derives the real API endpoint); some providers
need an explicit `provider:` field plus a config block (see `ibm.mjs`'s and
`amazon.mjs`'s own header comments for their config shape). No new code.

### B. No provider claims it — write one
1. Open the site's career page, open the browser's Network tab, and search
   (or paginate). Almost every "SPA" career site — including ones that look
   client-rendered — calls a real JSON (or, less often, XML/HTML) endpoint
   under the hood; find it. A few (classic ASP.NET WebForms sites, some
   internal-tool-branded portals) genuinely have no such endpoint and need a
   POST-back or hidden-field extraction approach instead — see
   `sources/providers/tech-mahindra.mjs` for that pattern.
2. Write `sources/providers/<company-or-vendor>.mjs` following the
   contract in `sources/providers/README.md` (mirror `ibm.mjs` for
   a single-company JSON API, `zwayam.mjs` for a multi-tenant vendor, or
   `api-post.mjs`/`tech-mahindra.mjs` for a templated-POST/link-sniffing
   fallback). **Every provider must**: validate/allowlist the resolved host
   before fetching, pass `redirect: 'error'` on every request (SSRF guard),
   and use `ctx.fetchJson`/`ctx.fetchText` from `_http.mjs` (never a bare
   `fetch`) so retry/backoff/DNS-pacing apply.
3. Smoke-test it directly before wiring it into `providers.json`:
   ```bash
   node sources/bridge.mjs '{"name":"NewCo","provider":"newco","careers_url":"https://..."}'
   ```
4. Add the `providers.json` entry: `company`, `careers_url`/`api`, `domain`
   (for the UI's company-picker grouping — see `/api/companies`), and
   whatever `provider`/config keys the new module reads. No `type` field —
   every entry dispatches through `process_universal_api()` the same way.
   No `enabled` field either: whether a company is active is per-user
   dynamic state in `Settings.active_companies` (the DB), never written back
   to this file — `providers.json` is a static catalog of *how* to scrape a
   company, not *whether* to right now.
5. If the source is a *shared* ATS vendor (not a single company's own portal),
   see `sources/providers/ADDING_A_PROVIDER.md` for the checklist (tests, docs, the
   same SSRF/pagination guards).

Fetching a job's full description (when the listing payload didn't include
one for free) and computing its SimHash fingerprint / liveness classification
also happen in this layer — `node sources/process-jobs.mjs`, called
from `backend/services/common.py`'s `process_jobs()`. Don't add Python-side
`httpx`/`BeautifulSoup` syncing code for a new target; if it needs
network-facing logic, it belongs in a `.mjs` module here.

## 2. Modifying Database Models
1. The project uses SQLAlchemy (`backend/models.py`) and SQLite (`jobs.db`).
2. If you add a column to a model (e.g., `Job` or `Settings`), there is currently NO Alembic migration system in place.
3. For schema changes, you must provide a standalone migration script (like `backend/migrate_v4.py`) that users can run, executing raw SQL `ALTER TABLE` commands on the SQLite database.
4. Update `backend/schemas.py` to match the new columns in `models.py`.

## 3. Extending the AI Pipeline
The AI logic is located in `backend/ai_agent.py`.
- `bulk_evaluate_jobs`: Uses an LLM to assign a 0-100 `match_score` based on the candidate's resume and job description.
- `generate_application_materials`: A 3-phase generator (Actor -> Critic -> Fixer) that produces cover letters, cold emails, and LaTeX resumes.
- If adding a new generation step or template, ensure it adheres to the NDJSON streaming format expected by the UI (yielding objects with `"status"` and `"message"` or `"data"`).

## 4. Key Rules
- **Do not introduce heavy dependencies** without user approval (the Docker image must stay lean).
- **Concurrency**: Gemini evaluations are concurrent via `ThreadPoolExecutor` in `bulk_evaluate_jobs`. If you add another slow task, parallelize it similarly, but protect SQLite writes by committing sequentially.

## 5. Crowdsourcing Sync (`backend/crowdsourcing.py`)
Pushes/pulls jobs to/from `career-agent-api` (a **separate sibling repo**, not part of this
backend — a Cloudflare Worker running the "Give-to-Get" credit economy). See
`CAREERAGENT_MANUAL.md` § 17 for the full design.

**The one rule that matters here:** `POST /api/crowdsource/connect` must never mint or accept
anything that grants *local dashboard* access. Local auth is `POST /api/login` only — full
stop. This endpoint now requires the normal local bearer token like every other `/api/*`
route (it used to be public, which let anyone unauthenticated hijack the crowdsourcing
identity this instance pushes/pulls as — don't put it back in `PUBLIC_PATHS`). An earlier
version of the SSO flow also minted a local session for any Google/GitHub account holder
with no allowlist, and a later version leaked the local bearer token to `career-agent-api`
by routing the SSO exchange through the shared, token-injecting `api` axios instance instead
of a bare `axios` call — neither was a shortcut worth reintroducing. If you're touching auth
in this area, re-read `CLAUDE.md`'s "two separate trust boundaries" note first.

`POST /api/auth/sso` (`backend/routers/users.py`) is NOT a GitHub-code-exchange endpoint —
`career-agent-api` holds the GitHub OAuth app secret and exchanges the authorization code
itself; this backend has no GitHub OAuth config at all. Instead it's the multi-user
sign-in/approval endpoint: it re-verifies the career-agent-api cloud token
(`crowdsourcing.verify_cloud_identity()`, never a client-decoded JWT) and only issues a
local dashboard token if that email is already an `ACTIVE` `models.User` — see CLAUDE.md's
"Multi-user model" section.

- `push_jobs(db, user_id)` / `pull_jobs(db, user_id)` are the only two entry points that talk
  to `career-agent-api`, one connected account per user. Both are called from
  `backend/scheduler.py`'s per-user 10-minute interval jobs (`scheduler.activate_user()`)
  *and* from the on-demand `/api/crowdsource/push`/`/pull` routes — keep that shared, don't
  fork the logic between the two callers.
- `push_jobs()` must only mark a job `crowdsource_pushed_at` on a confirmed HTTP 200. If you
  change the success condition, make sure a network failure still leaves jobs eligible for
  retry on the next cycle instead of silently losing them from the backlog.
- The crowdsourcing JWT has no refresh (§17, §19 of the manual) — don't build retry logic
  that assumes 401 is transient; it means the user needs to reconnect from the Login page.
- If you touch the request/response shape of `/v1/jobs/push` or `/v1/jobs/pull` (career-agent-api's
  own paths — everything this backend sends there uses a `/v1/` prefix, not `/api/`, a
  mismatch that silently 404'd every push/pull/report/me call and the SSO identity check
  until it was caught), check `openapi.yaml` in this repo's root first — it's a Postman
  collection documenting career-agent-api's actual contract, checked in here for
  convenience; the sibling repo's own copy is still the source of truth if they ever diverge.

# Web UI Developer Instructions

The UI lives in `web/`, **vendored from [career-agent-web](https://github.com/koteshrv/career-agent-web)**.
It replaced the old `frontend/` app (deleted). Treat it as vendored code: a real UI change belongs
upstream, or the next sync overwrites it. Only fix selfhosted-mode wiring here.

## 1. Stack and Architecture
- **Framework**: React 19, TypeScript, Vite 8, Tailwind 4, `oxlint`.
- **Routing**: React Router DOM, all routes declared in `web/src/App.tsx`; pages in `web/src/pages/`.
- **Two modes, one build**: `IS_SELFHOSTED` (`web/src/lib/mode.ts`) is `VITE_APP_MODE === 'selfhosted'`,
  which Vite inlines as a literal so the unused mode tree-shakes away. **This repo always builds with
  `VITE_APP_MODE=selfhosted`** (`scripts/run.sh`, and the `webbuild` stage in `backend/Dockerfile`).
- **API client**: selfhosted mode uses the plain-`fetch` client in `web/src/lib/selfhosted/client.ts`
  — relative `/api/*` paths (same origin in production, the Vite dev proxy in development), bearer
  token in `localStorage.authToken`, and a redirect to `/signin` on 401. `web/src/lib/saas/*` is the
  hosted path and is not reachable in a selfhosted build; `web/src/lib/selfhosted/saasAdapter.ts`
  is what makes the shared components work against the local backend.
- **Serving**: the built `dist/` is copied to `backend/static/` and served by the SPA fallback at the
  bottom of `backend/main.py`. `AuthMiddleware` only guards `/api/*`, so static assets are public.

## 2. Streaming UI Responses
- Endpoints like `generate_application_materials` use NDJSON streaming (newline-delimited JSON).
- The client consumes them with `fetch` + `ReadableStreamDefaultReader` (the readers in
  `web/src/lib/selfhosted/client.ts`), never a JSON-parsing wrapper:
  ```typescript
  const response = await fetch('/api/endpoint', { headers: { Authorization: `Bearer ${token}` } })
  const reader = response.body?.getReader()
  const decoder = new TextDecoder()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const chunk = decoder.decode(value)
    // split on newlines and parse JSON objects
  }
  ```
- Always show progress (a log/terminal pane) when consuming a streamed endpoint.

## 3. Toast Notifications
- Do not add a toast library. Use the custom `useToast()` from `web/src/components/ui/toast.tsx`.

## 4. Adding New Routes
1. Create the page component in `web/src/pages/`.
2. Add a `<Route>` to `web/src/App.tsx`.
3. Navigation lives in `web/src/components/Header.tsx` and `BottomTabs.tsx`.

## 5. Backend Changes That Affect the UI
When a route's request/response shape changes, update `web/src/lib/selfhosted/client.ts` and the
types in `web/src/lib/api.ts`, and mirror the change upstream in career-agent-web — the selfhosted
adapter is the only thing holding the two contracts together.

# Chrome Extension Developer Instructions

This document provides focused instructions for AI agents modifying the `career-agent` Chrome extension.
See `CAREERAGENT_MANUAL.md` for a complete system overview.

## 1. Extension Architecture
The extension is built using Chrome Manifest V3.
- `manifest.json`: Contains permissions (`storage`, `activeTab`, `scripting`) and host permissions (`*://*.linkedin.com/*`, `*://*.naukri.com/*`).
- `background.js`: Service worker handling cross-tab messaging (`START_AUTO_SCRAPE`, `STOP_AUTO_SCRAPE`).
- `popup.html` / `popup.js`: The extension popup UI which manages the queue, batch submission, API token authentication, and auto-scrape configuration.
- `content_script.js`: Injected into LinkedIn and Naukri pages to append the "Save" buttons and extract job data.

## 2. Content Script Injection Strategy
The content script (`content_script.js`) polls every 2 seconds via `setInterval` to handle Single Page Application (SPA) DOM changes.
Instead of relying on fragile CSS classes for action bars, the injection logic looks for native buttons containing specific text (e.g., "apply", "save") and then navigates up the DOM tree to find the parent flex container action bar.

### Custom Job Boards
If adding support for a new job board (e.g., Indeed, Glassdoor):
1. Create an `injectNewSiteJobPage()` and/or `injectNewSiteListCards()` function.
2. Search for the native apply/save button.
3. Call `createSaveButton('Save to CareerAgent', getJobDataFn)`.
4. Append it to the native button's parent container.
5. Add the domain to `manifest.json` `host_permissions`.
6. Update the main `injectCareerAgentButton()` if/else block.

## 3. Chrome Storage & Queueing
The extension operates completely statelessly relative to the backend until the user explicitly hits "Submit Batch".
- Queued jobs are stored in `chrome.storage.local` under the `jobQueue` array.
- Processed URLs are stored in the `processedJobs` array to persist the green "Evaluated" state.
- If modifying the queue payload, ensure you update both `content_script.js` (where the object is pushed) and `popup.js` (where it is read and sent to the backend endpoint `POST /api/jobs/extension/batch`).

## 4. UI/UX Rules
- **Do not use `alert()`**. Use the custom `showToast(message, duration)` function in `content_script.js`.
- Always inherit native styling classes when injecting buttons into lists/feeds to match the host site's exact padding and fonts.
- Ensure buttons visually reflect their queue state (`Orange` for Queued, `Green` for Evaluated). 

# Troubleshooting Guide

This guide is intended for AI agents to quickly diagnose common issues in the `career-agent` platform.

## 1. Scraper Failures (Node bridge / provider issues)

**Symptom**: A target's `company_logs` entry says `"Bridge execution failed"` or times out.
- **Diagnosis**: `backend/services/universal_api.py` shells out to `node sources/bridge.mjs`; either `node` isn't on `PATH` (check the Docker image installs it — `backend/Dockerfile`), or the provider itself threw (network error, changed API shape, SSRF-allowlist rejection).
- **Fix**: Reproduce directly: `node sources/bridge.mjs '<the target as JSON, matching its providers.json row plus "careers_url">'` and read the error. If a provider's endpoint shape changed, fix the `.mjs` file (see `sources/providers/README.md`).

**Symptom**: A specific target returns 0 jobs but the company is definitely hiring ("Silent Failure").
- **Diagnosis**: Either the site genuinely has no matching keyword right now, the provider's `detect()`/`resolveApiUrl` no longer matches the site's current URL shape, or (for the bespoke `api-post`/`tech-mahindra`-style providers) the underlying page structure changed and the link-sniffing heuristic in `_generic-extract.mjs` no longer finds real job links.
- **Fix**: Run the target through `node sources/bridge.mjs '<entry JSON>'` directly and inspect the raw `jobs` array it returns — that isolates "provider found nothing" from "career-agent's own keyword/location post-filter dropped everything" (`check_keywords_and_location` in `backend/services/common.py`, applied *after* the provider returns).

## 2. AI Generation Errors (Gemini / Rate Limits)

**Symptom**: Jobs are stuck in "NEW" without match scores, or generation fails with `429 Resource Exhausted`.
- **Diagnosis**: The Gemini API rate limit has been hit (15 RPM for free tier).
- **Fix**: The backend automatically caches rate limits and backs off. You can review the penalty box status in `Settings.model_telemetry` via the `/api/settings` endpoint. If using `gemini-1.5-pro`, switch to `gemini-1.5-flash` in Settings to bypass severe quota restrictions.

**Symptom**: `Failed to generate: No career context found.`
- **Diagnosis**: The user hasn't uploaded their resume to the RAG knowledge base.
- **Fix**: The Actor phase requires chunks from ChromaDB. Direct the user to the "Knowledge Base" page in the UI to upload their `.pdf` or `.tex` resume.

## 3. Database Migration Issues

**Symptom**: `sqlite3.OperationalError: no such column: x`
- **Diagnosis**: An AI agent previously modified `models.py` but failed to run an `ALTER TABLE` query.
- **Fix**: CareerAgent uses raw SQLite, not Alembic. You must manually execute `ALTER TABLE jobs ADD COLUMN x TEXT;` using a python script like `backend/migrate_v4.py` or the `sqlite3` CLI tool on `jobs.db`.

## 4. Chrome Extension Not Syncing

**Symptom**: Clicking "Save" in the extension works, but clicking "Submit Batch" does nothing.
- **Diagnosis**: The extension cannot communicate with the FastAPI backend.
- **Fix**: 
  1. The popup has its own sign-in (it calls `POST /api/login` and keeps the bearer token in
     `chrome.storage.local`) — being signed into the dashboard is not enough, sign in there too.
  2. Ensure the popup's API URL matches the backend (`http://localhost:8000` by default; the Docker
     install serves the UI from that same origin).

## 5. LaTeX Compilation Errors

**Symptom**: Generating a resume returns a PDF error or broken NDJSON stream.
- **Diagnosis**: The generated LaTeX source contains invalid syntax (e.g., unescaped `&`, `%`, `$`, `_` characters).
- **Fix**: The generation prompt explicitly instructs the LLM to escape these characters, but hallucinations happen. Check the Critic phase output in the UI live logs. You may need to strengthen the `custom_guidelines` setting to strictly enforce LaTeX escaping.

