<p align="center">
  <img src="public/favicon.svg" width="56" height="56" alt="" />
</p>

<h1 align="center">CareerAgent</h1>

<p align="center">
  A privacy-first job search workspace: verified postings from company ATS boards, an application pipeline, and AI-tailored LaTeX resumes.
</p>

<p align="center">
  <a href="https://careeragent.fyi">careeragent.fyi</a> ·
  <a href="https://github.com/koteshrv/career-agent-extension">Browser extension</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="#run-it-yourself">Run it yourself</a> ·
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="AGPL-3.0 License" src="https://img.shields.io/badge/license-AGPL--3.0-black.svg" /></a>
  <img alt="React 19" src="https://img.shields.io/badge/React-19-black.svg" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-black.svg" />
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-black.svg" />
</p>

---

## Overview

CareerAgent is a set of repositories: this dashboard, the [API](https://github.com/koteshrv/career-agent-api), the [seeder](https://github.com/koteshrv/career-agent-seeder) (the crawler that fills the index), the [browser extension](https://github.com/koteshrv/career-agent-extension) and the [front door](https://github.com/koteshrv/career-agent) (docker compose for self-hosting). This repository is the dashboard; the extension handles form autofill, application tracking, every AI call, and local LaTeX compilation. Browsing jobs needs no account; sign-in is required for AI features and Pro, and account data (profile, pipeline, drafts) syncs through the API (see docs/ARCHITECTURE.md).

## Features

| Area | What you get |
|---|---|
| **Jobs** | Postings indexed directly from Greenhouse, Lever, Ashby and Workday boards. Search, country, workplace and recency filters. |
| **For you** | The same feed filtered by the search defaults in your profile, plus postings you pin by hand. Batch triage with AI scores each posting 1–5 with a verdict, matched and missing requirements. |
| **Pipeline** | Saved, applied, interviewing, offer and archived stages with follow-up reminders and a stats view. |
| **Drafts** | A tailored resume rendered into a LaTeX template and compiled inside the extension, with PDF preview, editable source, recompile, a diff against your original, and PDF/`.tex` download. Cover letters and cold emails too. Bring your own `.tex` resume to keep its layout. |
| **Profile** | Contact, experience, education, skills and search defaults, by hand or extracted from a resume PDF. Several stored resumes; one PDF is attached by autofill. |
| **Settings** | Extension pairing, theme and palette, anonymous outcome sharing, and an activity log showing every prompt sent to your AI provider. |

The extension is optional for browsing and tracking and required for anything that uses AI or touches application forms.

## Getting started

Requirements: Node.js 24 (`.node-version`) and npm.

```bash
git clone https://github.com/koteshrv/career-agent-web.git
cd career-agent-web
npm install
npm run dev -- --port 5174
```

The dev server proxies `/v1` and `/api` to the job index API. To pair an unpacked development build of the extension, paste its id into **Settings → Extension ID**, or set `VITE_EXTENSION_ID` in `.env`.

### Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Vite dev server with API proxy |
| `npm run build` | Type-check and production build to `dist/` |
| `npm run lint` | oxlint |
| `npm test` | Unit tests in `scripts/*.test.ts` (Node 24) |
| `npm run build:selfhost` | Self-hosted build (`VITE_APP_MODE=selfhosted`) to `dist/`: relative `/v1`, no sign-in, billing, marketing or third-party scripts |
| `npm run build:admin` | Operator console build to `dist-admin/` (hosted service only; self-hosters do not need it) |
| `npm run preview` | Serve the production build locally |
| `node scripts/check-overflow.mjs` | Walks the main routes at 390px and 1280px, signed out and in, and fails on horizontal overflow |

The overflow check needs Playwright with Chromium, which is not a dependency: `PLAYWRIGHT=/path/to/node_modules/playwright node scripts/check-overflow.mjs` (or have `playwright` resolvable). It starts its own mock dev server on port 5299; set `BASE_URL` to check a running one.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | empty | Job index base URL. Empty uses the proxy in development and the production API in builds. |
| `VITE_APP_MODE` | empty | `selfhosted` builds the self-host app (one local user, setup wizard, Settings → Self-host). Unset is the hosted site. |
| `VITE_EXTENSION_ID` | empty | Chrome Web Store id of the extension. Overridable at runtime in Settings. |
| `VITE_EXTENSION_STORE_URL` | built-in store link | Fallback Chrome Web Store link when `GET /v1/config` has none; unset, the built-in store link is used. |

Copy `.env.example` to `.env` and fill in what you need; `.env` and `.env.local` are ignored by git.

## Run it yourself

The whole stack (this web app, the API, a crawler and Postgres) runs on your own machine with Docker, with no account, no billing and no data leaving your computer except the AI provider you choose. Start from the front-door repo, which has the compose file and the setup guide: **https://github.com/koteshrv/career-agent**. The self-hosted API sends one anonymous weekly heartbeat by default; set `TELEMETRY=off` on the API to stop it (details in the front-door README).

This repo builds the web half as one image:

```bash
docker build -f Dockerfile.selfhost -t ghcr.io/koteshrv/career-agent-web:selfhost .
docker run --rm -p 8080:8080 ghcr.io/koteshrv/career-agent-web:selfhost   # expects the API at http://api:3000 on the same Docker network
```

nginx serves the app on port 8080 as a non-root user and proxies `/v1` and `/health` to `http://api:3000`. Open http://localhost:8080: the first visit runs a four-step setup (AI provider, resume, job boards, first crawl); every step can be skipped and says what stops working if you do. Settings → Self-host has the same forms plus the crawl schedule and the token for the browser extension. `npm run build:selfhost` makes the same build without Docker; `VITE_SAAS_MOCK=1 VITE_APP_MODE=selfhosted npm run dev` runs it with no API at all.

## Tech stack

React 19 · TypeScript · Vite · Tailwind CSS v4 · react-router · SWR · self-hosted fonts.


## Deployment

The hosted site at careeragent.fyi is this build served as static files; it calls `https://api.careeragent.fyi` directly and `public/_headers` carries the content security policy, HSTS and asset caching (use equivalent headers behind your own server). There is no server-side code: the API serves crawler job pages and sitemaps. The extension accepts messages only from `careeragent.fyi` and its subdomains, so AI features in the hosted build need that domain; the self-hosted build pairs with the extension through a token instead (see above). Release and deploy are handled by the maintainers.

## Privacy

Postings come from a public index. Account data syncs through the API; display preferences stay in `localStorage`. AI requests go from the extension straight to the provider you configured, authenticated with your own key. Optional anonymous outcome sharing reports response times by company and never includes names, resumes or notes. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full data model and security notes.

## Contributing

Issues and pull requests are welcome. Before opening a PR:

1. `npm run lint` and `npm run build` pass.
2. UI changes include a screenshot in light and dark themes.
3. Anything that crosses the extension bridge keeps the payload clamps in `src/lib/extensionBridge.ts` and the extension's `sanitize.ts` in sync.

## License

[GNU AGPL-3.0](LICENSE). If you run a modified version as a network service, you must offer its source to your users.
