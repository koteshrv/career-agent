# 05 Web LLD

- **Purpose**: low-level design of `web/`: two builds, routes, browser storage versus API, API call catalogue, auth, billing, AI metering, extension bridge, static content generation and hosting.
- **Audience**: full-stack engineers.
- **Source files**: `web/package.json`, `web/vite.config.ts`, `web/vite.admin.config.ts`, `web/scripts/build-content.mjs`, `web/src/App.tsx`, `web/src/admin/{main,Admin,api}.ts(x)`, `web/src/lib/{api,track,profileStorage,extensionBridge,beta,mode}.ts`, `web/src/lib/saas/{client,ai}.ts`, `web/src/context/AuthContext.tsx`, `web/src/pages/billing/{Checkout,Pricing}.tsx`, `web/public/_headers`, `web/public/_redirects`, `web/docs/ARCHITECTURE.md`.

The folder builds two separate SPAs: the public app (static hosting behind a CDN) and an admin console served by the private ops tooling.
A post-build script prerenders legal, help, blog, skill-by-city and compare pages, plus a crawler stub for `/jobs`, `/companies`, `/skills`, `/insights`, `/pricing` and `/extension` (section 11).
Candidate data lives in memory, not browser storage; the session is an HttpOnly cookie.
The app talks to the Chrome extension through `chrome.runtime.sendMessage` (externally connectable).

> **Self-host mode.** `VITE_APP_MODE=selfhosted` builds the same app as a single-user local UI: `SELFHOST` and `HOSTED` in `web/src/lib/mode.ts` are build-time constants, so hosted-only code (billing, marketing, help and blog content, static prerender) folds away. `BETA_FREE` in `web/src/lib/beta.ts` is true in that build, which hides `/pricing` and `/checkout` and upgrade prompts, and `web/scripts/build-content.mjs` exits immediately. Self-host pages live in `web/src/pages/selfhost/`. This page describes the hosted build unless it says otherwise.

## 1. Two builds

Two Vite configs, selected by the npm script (`web/package.json`).

| Parameter | Main app | Admin app |
| --- | --- | --- |
| Build command | `npm run build`: `tsc -b && vite build && node scripts/build-content.mjs` | `npm run build:admin`: `tsc -b && vite build --config vite.admin.config.ts && mv dist-admin/admin.html dist-admin/index.html` |
| Config | `web/vite.config.ts` | `web/vite.admin.config.ts` |
| HTML / TSX entry | `index.html`, `src/main.tsx` | `admin.html`, `src/admin/main.tsx` |
| Base URL | `/` | `/admin/` |
| Output | `dist/` | `dist-admin/` |
| Public dir | `public/` | `publicDir: false` (public site assets are not copied) |
| Dev proxy | `/v1` and `/api` to the production API or `VITE_API_TARGET`; the origin is rewritten; `VITE_DEV_JWT` is injected | `/v1` to `VITE_API_TARGET` |
| Hosting | Static hosting behind the CDN | Served at `/admin/` by the private ops tooling, behind an access-controlled hostname |
| Post-build | `scripts/build-content.mjs` | rename of `admin.html` |

[INFERRED] Vite groups all `lucide-react` icons into one `icons` chunk (stated in `web/docs/ARCHITECTURE.md`; not re-checked in `vite.config.ts`).

```mermaid
flowchart TD
  App["src/ main app"] --> ViteMain["vite build"]
  ViteMain --> Dist["dist/"]
  Content["content/ markdown"] --> Script["scripts/build-content.mjs"]
  Dist --> Script
  Script --> Dist
  Dist --> Static["Static hosting behind the CDN"]
  Admin["src/admin/"] --> ViteAdmin["vite build admin config"]
  ViteAdmin --> DistAdmin["dist-admin/"]
  DistAdmin --> Ops["Private ops tooling serves /admin/"]
```

*The main app is built to static files for the CDN; the admin bundle is built separately and served by private ops tooling.*

## 2. Routes

React Router (`react-router-dom` 7) in `web/src/App.tsx`. Production maps every non-static path to the SPA shell in `web/public/_redirects`.

### 2.1 Public discovery routes

| Path | Component | Purpose |
| --- | --- | --- |
| `/` | `Root` | Landing; redirects to `/jobs` when the signed-in hint exists |
| `/jobs` | `Home mode=all` | Job search with facets; free-text `q` as typed, sector filter |
| `/jobs/:id` | `Home mode=all` | Job detail over the search |
| `/jobs/:skill/:city` | `SkillCity` | Skill by city landing |
| `/compare/:slug` | `Compare` | Competitor comparison |
| `/companies`, `/companies/:slug` | `Portals`, `CompanyPage` | Company directory and page |
| `/skills`, `/skills/:skill` | `SkillsIndex`, `SkillPage` | Skills |
| `/insights`, `/insights/:category` | `InsightsIndex`, `InsightPage` | Market insights |
| `/analytics` | `Analytics` | Public metrics |
| `/status` | `Status` | System status |
| `/share` | `Share` | Share generator |
| `/r/:code`, `/invite/:code` | `Referral` | Referral landing. `/invite/:code` is the main link; `/r/:code` still works. Both have `_redirects` rules. |

### 2.2 Static content, support, legal

| Path | Component | Note |
| --- | --- | --- |
| `/about`, `/methodology`, `/privacy`, `/terms`, `/contact`, `/refund`, `/shipping` | matching page components | Prerendered by `build-content.mjs` |
| `/help`, `/help/:slug` | `HelpIndex`, `HelpArticle` | `HOSTED` builds only; articles in `web/content/help/` |
| `/blog`, `/blog/:slug` | `BlogIndex`, `BlogPost` | `HOSTED` only; posts in `web/content/blog/` |
| `/extension` | `Extension` | Install page |
| `/report` | `Report` | Report a bad posting |

### 2.3 Account routes

| Path | Component | Guard |
| --- | --- | --- |
| `/documents` | `Documents` | `RequireAccount` |
| `/following` | `Following` | `RequireAccount` |
| `/drafts` | `Drafts` | `RequireAccount` |
| `/pipeline`, `/pipeline/followups`, `/pipeline/stats` | `Pipeline` tab board, follow-ups, stats | `RequireAccount` |
| `/profile` | `Profile` | `RequireAccount` |
| `/settings`, `/settings/activity` | `Settings`, `Logs` | none seen |
| `/account`, `/account/billing` | `Account`, `AccountBilling` | `RequireAuth` |
| `/pricing` | `Pricing` | public, hidden when `BETA_FREE` |
| `/checkout` | `Checkout` | `RequireAuth`, hidden when `BETA_FREE` |

### 2.4 Auth, pairing and legacy aliases

| Path | Target |
| --- | --- |
| `/signin` | `SignIn` (email code, Google and GitHub; `web/src/pages/auth/SignIn.tsx`) |
| `/verify` | `Verify`: Turnstile bot check (`web/src/components/BotCheck.tsx`), exchanged by `POST /v1/auth/session` |
| `/auth/callback` | `AuthCallback`: `POST /v1/auth/email/verify` |
| `/extension/connect` | `ExtensionConnect` |
| `/signup`, `/matches`, `/explore`, `/dashboard`, `/home`, `/portals`, `/resumes`, `/quick-generate`, `/tracker`, `/applications`, `/followups`, `/logs`, `/matches/:id` | redirects to `/signin`, `/jobs`, `/companies`, `/documents#resumes`, `/drafts`, `/pipeline`, `/pipeline/followups`, `/settings/activity`, `/jobs/:id` (in `App.tsx`) |

Signed-in users with a profile are redirected from a bare `/jobs` to the For you view.

### 2.5 Admin console (`dist-admin`)

Mounted in `web/src/admin/main.tsx`; route `/admin/:tab?` (`web/src/admin/Admin.tsx`). The tabs are the `TABS` array: overview, activity, product, users, ai-usage, costs, errors, jobs, payments, referrals, reports, announcement, features, tasks, system, search, audit. Notable tabs:

- **Search** (`AdminSearch.tsx`, `searchLogic.ts`): Postgres versus Meilisearch counts, lag, pending changes, queue and sync runs.
- **Product**: a Visitors section (unique visitors, funnel, country, state and city tables) and a Sources table (`utm_source` or referrer host, campaign, visitors from first visits, signed up from the users' first-touch columns; accounts with none are `unknown`).
- **Users**: a sortable users table, and a user page (`AdminUserPage.tsx`, `/admin/users/:id`) with tabs Activity, AI requests, Payments, Referrals and Uploads.
- **Features**: feature flags (`AdminFeatures.tsx`, `/v1/admin/features`).

The API answers 404 to non-admins and the console then shows the not-found page. Destructive admin actions use an in-page confirm dialog.

## 3. Browser storage versus API

No candidate records (resume, applications, notes, profile) go to `localStorage` (`web/src/lib/profileStorage.ts`).

### 3.1 Storage keys

| Engine | Key | Holds | Source |
| --- | --- | --- | --- |
| local | `careeragent-theme` | theme | `web/src/components/ThemeProvider.tsx` |
| local | `careeragent-palette` | accent palette | `web/src/lib/palette.ts` |
| local | `careeragent_extension_id` | dev extension id override | `web/src/lib/extensionBridge.ts` |
| local | `careeragent_api_url` | dev API base override | `web/src/lib/api.ts` |
| local / session | `careeragent_session_jwt` | Turnstile bot-check JWT; the API issues it for 24 hours | `web/src/lib/api.ts` |
| local | `careeragent-signed-in` | `"1"` hint to avoid a landing flash | `web/src/context/AuthContext.tsx` |
| local | `careeragent_onboarded` | onboarding dismissed (account-scoped) | `web/src/components/Onboarding.tsx` |
| local | `careeragent_overview` | cached `/v1/stats/overview` | `web/src/lib/overviewCache.ts` |
| local | `careeragent_referral_offer` | pending referral code | `web/src/lib/referralLink.ts` |
| local | `careeragent_install_dismissed` | install banner dismissed | `web/src/components/Header.tsx` |
| local | `careeragent_reported_jobs` | job ids the user reported | `web/src/lib/useReportedJobs.ts` |
| local | `careeragent_apply_prompt_asked` | jobs already prompted | `web/src/lib/applyFlow.ts` |
| local | `careeragent_apply_ext_snoozed_until` | extension install prompt snooze (14 days) | `web/src/lib/extensionInstall.ts` |
| local | `careeragent_draft_look` | resume layout choice | `web/src/pages/Drafts.tsx` |
| local | `careeragent_extension_synced_at:<user>` | last extension sync time | `web/src/lib/profileStorage.ts` |
| local | `careeragent_answers_uploaded:<user>` | answer bank imported flag | `web/src/lib/profileStorage.ts` |
| local | `careeragent_admin_refresh` | admin refresh seconds | `web/src/admin/refresh.ts` |
| local | `careeragent_deleted_application_ids` | legacy-migration key (excluded from the legacy-data check) | `web/src/lib/profileStorage.ts` |
| local | `ca_next_steps:<userId>` | dismissed "next steps" rows | `web/src/lib/nextSteps.ts` |
| local | LinkedIn notes store (last 24) | browser-only notes, listed in Documents | `web/src/lib/linkedinNotes.ts` |
| session | `careeragent_api_logs` | recent AI prompt log for the tab | `web/docs/ARCHITECTURE.md` |

### 3.2 What stays in memory and what is sent

1. An in-memory account store via `useSyncExternalStore` (`web/src/lib/profileStorage.ts`). `loadAccount(userId, email)` fetches `/v1/profile/details`, `/v1/pipeline`, `/v1/scores` and `/v1/drafts`; `flushAccount()` clears it on sign-out. Account writes (pipeline, details, drafts) go through `createSyncQueue` (`web/src/lib/syncQueue.ts`): one chain per key so an older PUT cannot land after a newer one, failed writes wait in a retry list with backoff (also on `online`), a 4xx is reported and dropped, and an account refresh does not overwrite while writes are unsaved. The page also flushes with `keepalive` on unload; pipeline URLs are restricted to http(s) (checked by the API too) and there is a bulk import.
2. `forPrompt()` strips `resumeText`, `resumeFileName`, `gender`, `veteranStatus`, `disabilityStatus`, `updatedAt`, `currentCtcFixedLpa`, `currentCtcVariableLpa` and `expectedCtcLpa` before any AI call (`web/src/lib/saas/ai.ts`).
3. `track.ts` sanitises event props (primitives, short strings, drops strings containing `@`, 1024-byte cap) and redacts emails, tokens and query strings in error text. It does nothing when `navigator.doNotTrack === '1'` (`web/src/lib/track.ts`).

## 4. API call catalogue

Clients: public `web/src/lib/api.ts`, `track.ts`, `statsApi.ts`; authenticated `web/src/lib/saas/client.ts`; admin `web/src/admin/api.ts`. Route semantics are in pages 04a to 04c.

### 4.1 Public endpoints

| Method | Endpoint | Function | Source |
| --- | --- | --- | --- |
| POST | `/v1/auth/session` | `exchangeTurnstile()` | `web/src/lib/api.ts` |
| GET | `/v1/jobs/default` | `defaultFeedFetcher()` | `web/src/lib/api.ts` |
| GET | `/v1/jobs`, `/v1/jobs/:id`, `/v1/companies`, `/v1/companies/:slug`, `/v1/skills`, `/v1/insights/:category` | SWR `fetcher()` | `web/src/lib/api.ts` |
| GET | `/v1/jobs/fingerprint/:hash` | `findIndexedJob()` | `web/src/lib/api.ts` |
| POST | `/v1/jobs/:id/report` | `reportJob()` | `web/src/lib/api.ts` |
| GET | `/v1/stats/overview` | `fetchStatsOverview()` | `web/src/lib/statsApi.ts` |
| POST | `/v1/events` | `track()` | `web/src/lib/track.ts` |
| POST | `/v1/client-errors` | `trackClientError()` | `web/src/lib/track.ts` |

Several of these paths (`/v1/jobs/fingerprint/:hash`, `/v1/jobs/:id/report`, `/v1/skills`, `/v1/insights/:category`, `/v1/companies/:slug`) are not in the route list of page 04a, which was built from the registrations in `api/src`. [INFERRED] they map to the stats routes (`/v1/stats/skills`, `/v1/stats/companies/:slug`) or are legacy; check `web/src/lib/api.ts` before relying on them.

### 4.2 Authenticated endpoints (cookie `ca_session`)

Every row is in `web/src/lib/saas/client.ts`.

| Group | Endpoints |
| --- | --- |
| Session | POST `/v1/auth/email/start`; POST `/v1/auth/email/verify`; GET `/v1/auth/session`; POST `/v1/auth/signout`; POST `/v1/auth/extension-token` |
| Billing | GET `/v1/billing/plans`; GET `/v1/pricing`; POST `/v1/billing/checkout`; POST `/v1/billing/change-plan`; POST `/v1/billing/confirm`; POST `/v1/billing/subscription/cancel`; GET `/v1/billing/invoices` |
| Account | DELETE `/v1/account` (body `{ confirm: <own email> }`, 204, 5 per hour, admin accounts refused; `api/src/saas/account.ts`); POST `/v1/account/import`; GET `/v1/account/export`. The Account page (`web/src/pages/account/Account.tsx`) offers a data export download and a delete that asks the user to type their email. |
| AI | POST `/v1/ai/evaluate`, `/draft`, `/resume-import`, `/resume-structure`, `/draft-answer`, `/tailor`; GET `/v1/ai/usage` |
| Resume render | POST `/v1/resume/render`, `/v1/resume/render-latex` |
| Profile | GET and PUT `/v1/profile`; GET and PUT `/v1/profile/details` |
| Matches | GET `/v1/matches`; GET `/v1/matches/candidates`; POST `/v1/matches/rank-all`; GET `/v1/matches/rank-all/status`; POST `/v1/matches/estimate` |
| Saved searches and alerts | `/v1/searches` GET and POST, DELETE `/:id`; `/v1/search-alerts` GET and POST, PATCH and DELETE `/:id`, POST `/:id/seen` |
| Follows | `/v1/follows` GET and POST, DELETE `/:id`, POST `/:id/seen` |
| Pipeline, scores, drafts | GET `/v1/pipeline`; PUT and DELETE `/v1/pipeline/:id`; GET `/v1/scores`; GET, PUT, DELETE `/v1/drafts`; GET `/v1/pipeline/extension-stats` |
| Resumes | `/v1/resumes` GET and POST; `/v1/resumes/:id` GET, PATCH, DELETE; GET `/:id/file`; PUT `/:id/primary` |
| Documents | `/v1/documents` GET and POST; GET `/:id/file`; DELETE `/:id` |
| Push and Telegram | GET `/v1/push/key`; POST and DELETE `/v1/push/subscribe`; `/v1/telegram/link` GET, POST, DELETE; POST `/v1/telegram/test` |
| Referrals and misc | GET `/v1/ref/:code`; GET `/v1/referrals/mine`; POST `/v1/ref/:code/redeem`; GET `/v1/config`; POST `/v1/feedback` |

Polling: `usePoll(active, tick, maxMs)` (`web/src/lib/usePoll.ts`) backs off 5 s, 10 s, then 20 s, pauses while the tab is hidden, ticks at once when it shows again, and gives up after 10 minutes; `Home.tsx` (country rank) and `RankAllControl` use it instead of fixed timers.

Search API features the web can use (page 04c): `GET /v1/jobs` takes opt-in `facets=`, uppercase `OR` (max 5 alternatives) and a leading `title:` in `q`, and returns `ignored_params` and `ignored_values`; `GET /v1/jobs/:id/stats` gives 30-day view and apply counts, `null` under 5; `GET /v1/matches/candidates` accepts `evaluated=1` and `sort=ai`.

Natural-language query parsing is client-side (`web/src/lib/nlquery.ts`) and calls no endpoint. The free-text `q` is sent as typed with optional filter hints; the toolbar is a one-pill phrase search (`JobsToolbar.tsx`, `SortMenu.tsx`); there is a sector filter (`lib/sectorApi.ts`, `AllFiltersDialog.tsx`), a busy-retry state (`lib/feedRetry.ts`), and an "About N results (0.xx s)" line for text searches.

### 4.3 Admin endpoints

All in `web/src/admin/api.ts`; the API 404s non-admins. Main groups: overview, users (list, credits, pass, delete), referrals, jobs (detail, hide), companies (hide), payments, `run/:task`, audit, system, reports (list, update), announcement (get, set), activity feed, costs and cost settings, email, search status, visitors (with `by_source`), product metrics, user uploads and file URLs, and feature flags. Exact paths are the `/v1/admin/*` routes listed in page 04a.

## 5. Authentication and session

1. Sign-in: `POST /v1/auth/email/start` with `{ email }` (`web/src/lib/saas/client.ts`); a 6-digit code is mailed; then `POST /v1/auth/email/verify` with `{ email, code }`. The email link goes to `/auth/callback?token=...` and calls the same verify route.
2. The API sets an HttpOnly, SameSite=Lax cookie (Secure in production); requests use `credentials: 'include'`.
3. On mount, `AuthProvider` calls `getSession()` (`web/src/context/AuthContext.tsx`) and stores `careeragent-signed-in`.
4. On tab focus the client runs `refreshAccount()` then `renewExtensionToken(email)`; a 30-minute timer also renews the extension token.
5. Every AI reply carries `creditsLeft`; the window event `careeragent_credits_left` updates the credit meter without a refetch.

In self-host mode there is no sign-in: the UI uses the local install token (`web/src/pages/selfhost/`, `api/docs/SELFHOST.md`).

## 6. Billing and Razorpay checkout

Checkout runs in `web/src/pages/billing/Checkout.tsx`.

```mermaid
sequenceDiagram
  actor User
  participant App as Web Checkout.tsx
  participant RZP as Razorpay checkout.js
  participant API as API
  participant PG as Postgres
  User->>App: choose Plus or Pro
  App->>API: POST /v1/billing/checkout
  API-->>App: order id, key, amount
  App->>RZP: open modal
  User->>RZP: pay
  RZP-->>App: payment id, order id, signature
  App->>API: POST /v1/billing/confirm
  API->>API: verify HMAC signature
  API->>PG: activate plan, grant credits
  API-->>App: fresh session
```

*Order creation, modal payment, signature verification and plan activation.*

### 6.1 Plans and mode

- Plans come from the API (`GET /v1/pricing`, `GET /v1/billing/plans`). Free has 10 credits; Plus and Pro are one-time 30-day passes with more credits (400 on Pro by default). Prices and credit counts are in `api/src/saas/pricing.ts` and `api/src/saas/credits.ts`; stored ranking depth is in `api/src/saas/rank-store.ts`.
- The API supports `subscription` mode, but the web sends `mode: 'once'` when `payOnce` is true (`Checkout.tsx`).
- `BETA_FREE` (`web/src/lib/beta.ts`) is true only in the self-host build. When true, `/pricing` and `/checkout` redirect to `/` and upgrade prompts are hidden.

## 7. AI features and metering

All AI calls go through the metering wrapper in `web/src/lib/saas/ai.ts`.

| Feature | Endpoint | Credits | Function |
| --- | --- | --- | --- |
| Evaluate | `POST /v1/ai/evaluate` | 0.5 | `web/src/lib/saas/ai.ts` |
| Draft | `POST /v1/ai/draft` | 0.5 (0.25 short answers) | same |
| Tailor | `POST /v1/ai/tailor` | 1 | same |
| Resume import | `POST /v1/ai/resume-import` | 0.5 | same |
| Resume structure | `POST /v1/ai/resume-structure` | 0.5, free if cached | same |
| Rank all | `POST /v1/matches/rank-all` | batch quota | `web/src/lib/saas/client.ts` |

Costs are the API's; see page 04b. `meter()` behaviour (`web/src/lib/saas/ai.ts`): success sets credits and invalidates `v1/ai/usage`; 401 throws a sign-in gate; 403 an upgrade gate; 402 shows the upgrade dialog; 429 and 503 show a retry or paused message without an upgrade prompt.

## 8. Extension bridge

The page calls `chrome.runtime.sendMessage(extensionId, ...)` directly; there is no content-script relay (`web/src/lib/extensionBridge.ts`). Chrome allows it because the manifest lists `externally_connectable` matches for `careeragent.fyi` and `jobs.careeragent.fyi` (`extension/wxt.config.ts`). Page 05b covers the extension side.

```mermaid
sequenceDiagram
  participant Web as Web app
  participant Ext as Extension service worker
  participant API as API
  Web->>Ext: ping
  Ext-->>Web: status, version, hosted token state
  Web->>Web: needsRenewal(hosted)
  Web->>API: POST /v1/auth/extension-token
  API-->>Web: token, expiresAt
  Web->>Ext: set_hosted_token
  Ext-->>Web: saved
  Web->>Ext: get_state
  Ext-->>Web: profile, applications
```

*Ping, token renewal and state sync between web app and extension.*

- Extension id resolution order: the last answering id, `localStorage careeragent_extension_id`, the id from `GET /v1/config`, the Chrome Web Store id, then the development id (`web/src/lib/extensionBridge.ts`). The development id is derived from a pinned manifest key.
- Pipeline delete sync: `get_state` also returns `deleted`, a map of application id to delete time; `profileStorage.ts` drops a local pipeline job when the extension deleted it later than the job's `updatedAt`, so a job deleted in the extension is deleted from the account too. Older extension builds omit `deleted`.
- Actions sent: `ping`, `set_hosted_token`, `clear_hosted_token`, `get_state`, `save_profile`, `upsert_application`, `delete_application`, `save_resume`, `add_resume`, `get_resume`, `delete_resume`, `export_data`, `import_data`. The resume size limit and 30 requests per minute are enforced on the extension side (page 05b).
- The extension token is the `cae_` bearer minted by `POST /v1/auth/extension-token` (`api/src/saas/session.ts`).

## 9. Page load sequence

```mermaid
sequenceDiagram
  actor B as Browser
  participant Edge as CDN / static host
  participant SPA as App shell
  participant API as API
  B->>Edge: GET /jobs
  Edge-->>B: index.html and assets
  B->>SPA: mount
  par session
    SPA->>API: GET /v1/auth/session
    API-->>SPA: session or 401
    SPA->>API: profile details, pipeline, scores, drafts
  and feed
    SPA->>API: GET /v1/jobs
    API-->>SPA: jobs, total, facets
  end
```

*The shell loads from the edge; session hydration and the job feed then run in parallel against the API.*

## 10. Analytics events

The app posts sanitised events to `POST /v1/events` (`web/src/lib/track.ts`) and loads no third-party tracker (`web/docs/ANALYTICS_AND_SEO.md`).

| Event | Trigger | Source |
| --- | --- | --- |
| `search_run` | search submitted | `web/src/pages/Home.tsx` |
| `job_view` | job opened in the reading pane | `web/src/components/ReadingPane.tsx` |
| `apply_click` | external apply link clicked | `web/src/lib/applyFlow.ts` |
| `draft_click` | draft generated | `web/src/pages/Drafts.tsx` |
| `tailor_click` | tailoring started | `web/src/pages/Drafts.tsx` |
| `visit` | page visit; carries `utm_*` and the referrer host (`visitSource` in `web/src/lib/attribution.ts`, called from `web/src/main.tsx`). The privacy page discloses the anonymous visitor id and approximate-location counting. | `web/src/lib/attribution.ts` |
| `extension_seen` | the extension answered a ping, once per session | `web/src/lib/extensionBridge.ts` |
| `extension_apply`, `extension_autofill` | the extension reports an apply or autofill (ATS name only) | `web/src/lib/extensionBridge.ts` |
| `install_click` | install link clicked | `web/src/components/Header.tsx` |

Property lists per event were not re-verified [INFERRED].

## 11. Static content and SEO build

`web/scripts/build-content.mjs` runs after `vite build`.

1. Exits immediately when `VITE_APP_MODE === 'selfhosted'`.
2. Bundles `src/ssr/legal.tsx` and prerenders `/privacy`, `/terms`, `/refund`, `/shipping`, `/contact`, `/about` and `/methodology` into `dist/<path>.html`, then removes `dist-ssr/`.
3. Renders the help articles and blog posts from `content/help/` and `content/blog/` with JSON-LD.
4. Emits skill-by-city pages at `dist/jobs/<skill>/<city>.html` (the skill and city lists are in `web/src/lib/seoPages.ts`).
5. Emits compare pages at `dist/compare/<slug>.html`.
6. Prerenders a stub (title, description, canonical, h1, a few links; the SPA replaces `#root` on load) for `/jobs`, `/companies`, `/skills`, `/insights`, `/pricing` and `/extension` from the `PRERENDER` table. Their bare `_redirects` rewrites were removed because rules beat files, and `web/scripts/redirects.test.ts` guards that.
7. Emits `dist/blog/rss.xml`, `dist/sitemap-static.xml` and a `dist/sitemap.xml` index. Job sitemaps are served by the API and listed in `robots.txt`.

Canonical tags omit trailing slashes because the static host serves `dist/<path>.html` at `/<path>`.

## 12. Hosting and tests

- `web/public/_headers`: a CSP with `default-src 'self'` and no `'unsafe-inline'` in `script-src` (`style-src` still allows it), plus Turnstile, Razorpay and the API host; `object-src 'none'`, `frame-ancestors 'none'`; HSTS one year; `nosniff`; `strict-origin-when-cross-origin`; `/assets/*` immutable for one year; the preview hostname gets `X-Robots-Tag: noindex`.
- `web/public/_redirects`: SPA rewrites of client routes to `/` (including `/r/*` and `/invite/*`); a root `404.html` turns off the host's SPA fallback so unknown paths return 404.
- `web/public/robots.txt`: search engines, AI assistant fetch and search agents (for example OAI-SearchBot, ChatGPT-User, Claude-User, Claude-SearchBot, PerplexityBot, Perplexity-User) and link-preview bots get `Allow: /` except `/api/`, `/v1/`, `/signin`, `/verify`, `/report`, `/jobs?*skills=` and `/jobs?*seniority=`. Every other crawler, including AI training crawlers (ClaudeBot, GPTBot, Google-Extended), gets `Disallow: /`. Both sitemaps are listed.
- Tests: `npm test` runs `node --test 'scripts/*.test.ts'`; there are dozens of test files in `web/scripts/`. `web/scripts/test-node24.sh` runs tests, lint and `tsc -b` under `node:24-alpine`. `web/scripts/redirects.test.ts` checks that routes in `App.tsx` have a `_redirects` rule. Lint: `npm run lint` runs `oxlint`.
