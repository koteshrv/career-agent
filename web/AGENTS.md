# AGENTS.md

CareerAgent web: the React 19 / Vite / Tailwind v4 site at careeragent.fyi (static build on Cloudflare Pages) plus a separate admin build served by `career-agent-ops`. Talks to `career-agent-api` (`api.careeragent.fyi`, `/v1`) and the Chrome extension (`externally_connectable` bridge).

## Layout
- `src/` app: `pages/` routes (router in `App.tsx`; `Stats.tsx` includes `CompanyPage` with CLS-safe About section), `components/`, `lib/` (`saas/` API client + types, `extensionBridge.ts`), `admin/` admin app (Admin tabs: Overview with Live now strip, Activity cross-user feed, Product analytics & cohorts, System API health), `ssr/` build-time prerender helpers.
- `admin.html` + `vite.admin.config.ts`: admin build, base `/admin/`, output `dist-admin/`.
- No Pages Functions (zero Workers requests; the free quota was exceeded): crawler job pages and sitemaps are served by the API (`api.careeragent.fyi/j/:id`, `/sitemap.xml`, `/sitemap-jobs/:name`), the visitor's country is learned by the API from `cf-ipcountry`. Shared job links are `https://api.careeragent.fyi/j/:id`; in-app links stay `/jobs/:id`.
- `public/`: `_headers` (CSP, HSTS), `_redirects` (SPA rewrites; rules beat files, so never cover a built page), `sw.js`, `llms.txt`, sitemaps.
- `content/` + `scripts/build-content.mjs`: static legal/help/blog pages written after the Vite build.
- `scripts/*.test.ts`: pure unit tests. `openapi.yaml`: mirror of the API's spec (update when the API contract changes).
- `docs/`: see `docs/README.md`.

## Commands
- `npm run dev` (port 5173, or `./scripts/run.sh` for 5174); proxies `/v1` to the API.
- `npm run lint` (oxlint; warnings exist, errors must not), `npx tsc -b` (typecheck).
- `npm test` = `node --test 'scripts/*.test.ts'`; needs Node 24 (`.node-version`) for native TypeScript. Node 22 fails every file at import.
- `npm run build` = tsc + vite build + `build-content.mjs` into `dist/`.
- `npm run build:admin`, then `rsync -a --delete dist-admin/ ../career-agent-ops/admin-web/` (ops serves it).
- `node scripts/check-overflow.mjs`: responsive overflow check (needs Playwright).

## Hard rules
- Pushing `main` deploys live in about 60 s and costs a Pages build. Push main only after owner approval; batch releases.
- Deploy order: API first when a web change depends on it (prod API can lag the web; an early web push has broken prod before). Admin changes also need the ops rsync above.
- Never commit `.env`, tokens, `dist/`, `dist-admin/`. Only `.env.example` is tracked.
- `src/lib/extensionBridge.ts` payload clamps must stay in sync with the extension's `sanitize.ts`.
- Do not delete unmerged branches or `~/wt/*` worktrees without comparing diffs against `origin/main` (squash merges hide ancestry).

## Conventions and gotchas
- The server matching profile (`GET`/`PUT /v1/profile`, `src/lib/serverProfile.ts`) carries optional bounded `resume_text` (max 6000 chars) feeding the profile embedding for matching.
- Jobs search (`src/lib/jobQuery.ts`): one box; `q` is free text sent as one string (no commas, skills never folded into it). Only a place, experience and "remote" are lifted out of the box as filters (`detectBox` in `nlquery.ts`). Skills filter only through `must_skills` (More filters > Must have skills). One builder (`pageFilters` + `jobsParams`/`listUrl`/`countUrl`) feeds the list, the results count and the dialog count, so they cannot differ; `total_capped` shows "1,000+". The response `search` block (`mode` all/partial/none, suggestions) drives the notice (`searchNotice.ts`); older APIs omit it and nothing shows. Profile defaults never add filters.
- Search bar: `LocationMenu` (country, then that country's cities from `/v1/stats/explore?country=XX`, count-ordered; countries from `/v1/stats/overview` `by_country`; no hard-coded city list) + one box + Filters button, in the header slot from 1280px. Typed place/experience/remote chips live inside the box (`fitChips` in `searchBar.ts`, "+N" when they overflow); the Filters badge counts them and the dialog lists and removes everything. No client-side post-filtering (`passes()` is gone): what the API returns is what shows. The header count is one line from the search response `total` (candidate mode adds a `countUrl` request).
- Landing totals come from `useOverview` (`/v1/stats/overview`, last value cached in localStorage by `overviewCache.ts`); never hard-code counts, show a skeleton until the first value. The logo strip keeps only logos that load; `CompanyLogo` shows the letter tile until its image loads.
- One score per job (`ScoreBadge`: AI score if reviewed, else the estimate) with one reason line (`scoreReason`), shown only once a profile/resume exists. One resume prompt: `ResumeHint` on phones, `ResumeFirst` in the reading pane.
- Jobs list AI tools (signed in with a profile): "AI reviewed" / "Sort by AI score" chips filter and sort the loaded list by stored evaluations (client-side); row checkboxes (no cap) replace the list header with `BulkEvaluateBar`, which runs the same `startRun` batch as `EvaluateTopButton` (1 job = `evaluate`, 2-20 = `evaluate_bulk`).
- Rank-all copy (Landing, Methodology, Pricing, RankingIllustration): ranking is on every plan; depth differs (Free the best 1,000 skill and title matches, Plus the best 5,000, Pro every active job in scope); top 10,000 stored; re-score at most once per 10 min. `RankAllStatus.depth` may later be 'full' | 'candidates' | 'basic' (optional).
- Ranking on the jobs page (`POST /v1/matches/rank-all`, `GET /v1/matches/rank-all/status`) is stored per user and built in the background on every plan; depth differs by plan (Free best 1,000 skill and title candidates, Plus best 5,000, Pro every active job in scope). Full description: the API repo's docs/RANKING.md. A country filter outside the profile's own scope is ranked on demand: Home reads `rank.country` from the candidates response (polls every 5 s while `running`), `RankAllControl` shows the progress bar or the country line, and the count is the stored list's `total`. Job locations: `group_places` counts distinct places (`group_size` counts postings).
- Resume templates (`src/lib/resumeTemplates/`, My documents > Resumes > Start from a template): three single-column `.tex` files with sample text, stored as base resumes via `uploadBase`. Each must pass the API's `latexProblem()` and compile with its pdflatex image; sources and licenses in `TEMPLATES_LICENSES.md` (add a row for any new one).
- Plans/limits copy lives in `src/lib/saas/limits.ts` (Plus and Pro paid tiers); `scripts/limits.test.ts` and `plans.test.ts` guard it.
- Landing (`src/pages/Landing.tsx`): Beta label and feedback link (`/report`), a static sample Jobs list (`ProductPreview`, labelled sample data), terms note and privacy line; every number still comes from `useOverview`. `/compare/<slug>` pages (Teal, Huntr, Simplify, career-ops) come from `src/lib/comparePages.ts`: one list drives the route, the static HTML and the sitemap (`build-content.mjs`); competitor facts only from their own sites, with a "where we are weaker" section.
- Add a `_redirects` rule for any new SPA route, and keep the SEO allow-list (SEOUpdater) in step for public routes.
- Product analytics and error tracking (`src/lib/track.ts`): own data, no cookies, no localStorage IDs, no third-party scripts. `track(name, props?)` batches events (up to 20) with keepalive fetch/sendBeacon to `POST /v1/events` for `search`, `job_view`, `apply_click`, `job_save`, `resume_build`, `upgrade_view`, `payment_start`. Global errors (`window.onerror`, `unhandledrejection`, React `ErrorBoundary`, and failed API calls / 5xx) report to `POST /v1/client-errors` (throttled to 5/min, deduplicated by message, query strings/emails/tokens stripped). Respects `navigator.doNotTrack === '1'`. Unit tests in `scripts/track.test.ts`.
- `logo-options/` and `scripts/logo_geom.py`/`make-icons.py` are logo design tooling, not runtime.

## Keeping docs current
Any change to behavior, commands, env vars, deploy steps or architecture must update this file or the relevant `docs/` file in the same commit. Record status changes in `career-agent-infra/docs/STATUS.md` (owned by the coordinator).
