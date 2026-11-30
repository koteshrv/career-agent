<p align="center">
  <img src="docs/media/logo.svg" width="72" alt="CareerAgent logo">
</p>

<h1 align="center">CareerAgent</h1>

<p align="center">
  Find jobs on the company career sites you choose, rank them against your resume, draft tailored resumes and
  cover letters, and autofill applications for you to review and submit.
</p>

<p align="center">
  <a href="https://github.com/koteshrv/career-agent/actions/workflows/smoke.yml"><img src="https://github.com/koteshrv/career-agent/actions/workflows/smoke.yml/badge.svg" alt="smoke test"></a>
  <a href="#license"><img src="https://img.shields.io/badge/license-AGPL--3.0%20%2B%20MIT-blue" alt="License: AGPL-3.0 and MIT"></a>
  <img src="https://img.shields.io/badge/self--host-docker%20compose-2496ED?logo=docker&logoColor=white" alt="Self-host with docker compose">
  <a href="https://careeragent.fyi"><img src="https://img.shields.io/badge/hosted-careeragent.fyi-111" alt="Hosted at careeragent.fyi"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> · <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="extension/README.md">Extension</a> · <a href="https://careeragent.fyi">Hosted version</a>
</p>

<p align="center">
  <img src="docs/media/demo.gif" width="720" alt="Demo: the extension reads a job, scores the fit, autofills the application and tracks it">
</p>

| Search every job, straight from the company | Self-host setup: your AI, your resume, your boards |
|---|---|
| <img src="docs/media/jobs.png" alt="Jobs list with a job open in the reading pane"> | <img src="docs/media/selfhost-setup.png" alt="Self-host setup wizard: choose an AI provider"> |
| **Extension: fit score before you apply** | **Extension: one-click autofill** |
| <img src="docs/media/extension-fit-score.png" alt="Extension side panel showing a fit score"> | <img src="docs/media/extension-autofill.png" alt="Extension filling an application form"> |

<p align="center">
  <a href="docs/media/careeragent-demo.mp4"><img src="docs/media/demo-video-poster.jpg" width="720" alt="Watch the 70-second CareerAgent demo video"></a>
  <br><sub>70-second demo: <a href="docs/media/careeragent-demo.mp4">careeragent-demo.mp4</a> · Chrome Web Store cut: <a href="extension/store/promo-video-1920x1080.mp4">promo-video-1920x1080.mp4</a></sub>
</p>

This repo is the whole product, and it runs on your own computer with one `docker compose up`: your data stays on your
machine and the AI is your own (an API key, a local model, or the AI CLI subscription you already have).

| Folder | What | Stack | License |
|---|---|---|---|
| [`api/`](api) | API, auth, AI layer, ranking, resume tailoring, DB schema and migrations | Node 24, Fastify, Postgres (pgvector), Redis | AGPL-3.0 |
| [`web/`](web) | the web app (`VITE_APP_MODE=selfhosted` for this build) | React 19, Vite, Tailwind | AGPL-3.0 |
| [`seeder/`](seeder) | the crawler, board catalog (`providers.json`) and ~240 ATS / career-site adapters | Python, Node | AGPL-3.0 |
| [`extension/`](extension) | Chrome extension: autofill, fit score, save and track (cloud, local-server and own-key modes) | TypeScript, WXT | MIT |
| [`bridge/`](bridge), `scripts/`, `docker-compose.yml` | the self-host stack and the CLI bridge | Node, shell | MIT |

The same code also runs the hosted service at [careeragent.fyi](https://careeragent.fyi) (`SELFHOST` unset).

- [Quickstart](#quickstart) · [First run](#first-run) · [AI options](#ai-options) · [Extension](#connect-the-extension)
- [Crawler](#the-crawler) · [Telemetry](#telemetry) · [Update](#updating) · [Backup](#backing-up-and-restoring)
- [Uninstall](#uninstalling) · [Troubleshooting](#troubleshooting) · [Security](#security-notes) · [FAQ](#faq)

## Quickstart

Needs Docker (Docker Desktop, or Docker Engine with the compose and buildx plugins) and about 5 GB of disk.

```bash
git clone https://github.com/koteshrv/career-agent.git && cd career-agent
docker compose up -d --build
```

Open <http://localhost:8080>. That is all: no `.env` is needed. The first start builds the three images from this repo
(about 10 minutes) and creates the database. No buildx (`docker: unknown command: docker buildx`)? Run
`scripts/build.sh && docker compose up -d` instead.

## First run

The app opens a setup wizard (`/setup`):

1. **AI**: pick a provider and press *Test* (see [AI options](#ai-options)). You can skip it: everything that is not
   AI (search, filters, the pipeline, autofill from your saved answers) works without one.
2. **Resume**: import a PDF, Word, text or LaTeX resume. It is stored in the `data` volume, encrypted.
3. **Boards**: pick presets (India GCCs, Product & startups, IT services, BFSI, Remote-first, ...) or search the catalog
   of more than 1,600 companies and their career sites.
4. **First crawl**: watch it fetch the boards you picked. After that it runs on a schedule (every 12 hours by default;
   Settings → Self-host → Schedule; 0 = manual only).

## AI options

Set in Settings → Self-host → AI. One provider at a time; with none, AI buttons say "Add an AI key in Settings".

| Option | What you enter | Notes |
|---|---|---|
| **Gemini API key** | key from <https://aistudio.google.com/apikey>, model | Google's free tier is enough for one person. |
| **OpenAI-compatible** | base URL, key, model | OpenAI, OpenRouter, Groq, or a local model: Ollama `http://host.docker.internal:11434/v1`, LM Studio `http://host.docker.internal:1234/v1`. |
| **Anthropic API key** | key, model | |
| **Your AI CLI subscription** | via the bridge below | Uses Claude Code or Antigravity, already signed in on this computer (other CLIs opt-in). |

Keys are encrypted at rest (AES-256-GCM, key in the `data` volume) and never shown again after you save them.

### Use your CLI subscription: the bridge

`bridge/bridge.mjs` is a small script (no dependencies, Node 18+) that runs **on your computer, outside Docker**, and
offers an OpenAI-compatible endpoint backed by the AI CLIs you have installed and signed in to (Claude Code and
Antigravity built in).

```bash
node bridge/bridge.mjs
# CareerAgent CLI bridge 0.1.0 listening on 127.0.0.1:8765, 172.17.0.1:8765
# models: claude-cli (/home/you/.local/bin/claude)
#   Base URL  http://host.docker.internal:8765/v1
#   API key   cab_...          (printed only the first time; later: node bridge/bridge.mjs --show-token)
#   Model     claude-cli
# Or open this link: it fills in the key for you
#   http://localhost:8080/settings#bridge_key=cab_...
```

Then open the link it printed (on the first run, or with `--show-token`), or go to Settings → Self-host → AI → **My CLI
subscription** and paste the key. That choice shows "Bridge found on this computer" while the bridge runs (the api checks
only the fixed `http://host.docker.internal:8765`), else the command to start it. The link carries the key in the part
after `#`, which the browser never sends to a server; the app reads it once and removes it from the address bar and the
history. Do not share the link. Keep the bridge running while you use AI features (a terminal tab, `tmux`, or a user
service).

| CLI | Model name | Status | How its tools are switched off |
|---|---|---|---|
| Claude Code (`claude`) | `claude-cli` | tested (2.1.x) | `--tools=` (no built-in tools), `--strict-mcp-config` (no MCP), `--safe-mode`, `--permission-mode dontAsk` |
| Antigravity (`agy`) | `agy-cli` | tested (1.5.x) | a deny-every-tool `PreToolUse` hook in the run directory, `--sandbox` |
| Gemini CLI, Codex, anything else | `<name>-cli` | **opt-in, at your own risk** | not switched off by the bridge. `BRIDGE_CMD_<NAME>='["cmd","arg"]'` (prompt on stdin, answer on stdout) and `BRIDGE_ENV_<NAME>='AUTH_VAR,...'` for the variables it needs. |

Gemini CLI and Codex are not built in on purpose. Codex's `--sandbox read-only` still lets its shell **read** your
files, and Gemini CLI's tool exclusion is unverified, so a job posting with a prompt injection could make them put
your SSH keys or tokens into a cover letter. If you add one anyway, the bridge prints a warning at start; see
[docs/BRIDGE_SECURITY.md](docs/BRIDGE_SECURITY.md) for the flags we would start from.

The bridge needs a token on every request, listens only on loopback and the Docker bridge address, accepts only
loopback and Docker-network peers, refuses browser requests, runs each CLI with no shell in an empty temporary
directory with a minimal environment (`PATH`, `HOME`, locale, proxy and that CLI's own sign-in variables, nothing
else), at most 2 at once, with a 3-minute timeout, and never logs prompts. Job postings are untrusted text (anyone
can write one): the prompt marks them as data, and the built-in CLIs run with their tools switched off by their own
flags, which limits what a prompt injection can make them do. That protection is only as good as each CLI honouring
those flags, so re-check after CLI upgrades. Details: [docs/BRIDGE_SECURITY.md](docs/BRIDGE_SECURITY.md).
Options: `node bridge/bridge.mjs --help` (`BRIDGE_PORT`, `BRIDGE_TOKEN`, `BRIDGE_TIMEOUT_MS`, `--show-token`,
`--rotate-token`).

> **Subscription terms.** Use only your own installed CLI, signed in with your own account, for your own use. Do not
> share a bridge with other people or run it as a service for others. Check your provider's terms: some subscriptions
> do not allow automated or programmatic use, and some count it against your limits.

## Connect the extension

Install the CareerAgent extension from the Chrome Web Store, open its Settings, choose **Local server**, and enter:

- URL `http://localhost:8080`
- the token from CareerAgent Settings → Self-host → **Connect extension** (`cas_...`)

Chrome asks for permission to reach `localhost:8080` at that moment. *Test connection* should turn green. Rotate the
token there if it leaks; the extension then needs the new one.

## The crawler

The `crawler` container fetches the public job listings of the boards you selected, from your own internet connection.

- **Only public endpoints**: each company's own ATS board (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, ...)
  or career page. No logins, no CAPTCHA solving, no proxies, no stealth browser tricks.
- **Polite**: a per-site rate limit, 3 boards at a time (`CRAWL_CONCURRENCY`), an honest User-Agent
  `CareerAgent-selfhost/<version>`, and only as often as your schedule says.
- **No AI**: job details are extracted by rules; your AI is used only for what you ask (scores, drafts, chat).
- Jobs that vanish from a board that was fetched successfully are marked expired.
- The board catalog ships in the image and is refreshed once a day from GitHub (`CATALOG_URL=` empty turns that off).

Run history and errors: Settings → Self-host → Crawl runs. A board that keeps failing usually changed its ATS:
please [open an issue](https://github.com/koteshrv/career-agent/issues) (adapters live in `seeder/sources/`).

## Telemetry

Both the server and the extension send anonymous stats by default; each has its own off switch. The server sends
nothing about your jobs, resume, AI or searches. The extension's stats do include the jobs you save or apply to (see
below).

**The server** sends one request a week to `https://api.careeragent.fyi/v1/telemetry/selfhost`:

| Field | Example | What it is |
|---|---|---|
| `install_id` | `3f6c...-...` | random UUID made at install, not linked to you or your machine |
| `version` | `0.1.0` | CareerAgent version |
| `ai_kind` | `openai_compat` | `gemini`, `openai_compat`, `anthropic` or `none` (never the key, URL or model) |
| `boards_selected` | `42` | number of boards you crawl |
| `jobs_active` | `3810` | number of open jobs in your database |
| `runs_7d` | `14` | crawl runs in the last 7 days |

The receiving API stores no IP address (it keeps only a salted hash for rate limiting). Turn it off:

```bash
echo TELEMETRY=off >> .env && docker compose up -d
```

**The extension**, in every mode including Local server and own-key, sends these to the hosted stats API at
`api.careeragent.fyi` (never to your server) while *Share anonymous stats* is on, which it is by default:

| When | Sent |
|---|---|
| you save a job, or the ATS confirms an application | the posting's URL and `SAVED` or `APPLIED` |
| you open a company in the side panel | the company name as a URL slug |

No sign-in or profile is attached, but the hosted API sees your IP address and timing, so this is your saved and
applied job history in a list of anonymous events. Turn it off in the extension: Settings → *Share anonymous stats*.
Full list: [extension README](extension/README.md#data-sent). The extension's autofill
field reports (*Help improve autofill*) are **not** sent in Local server or own-key mode: they need a hosted account.
The self-hosted web app loads no analytics or third-party scripts.

## Updating

```bash
scripts/update.sh
```

It pulls this repo, backs up, rebuilds the images and restarts. The database migrates itself when the api starts.
Release notes and breaking changes: [docs/UPGRADING.md](docs/UPGRADING.md).

## Backing up and restoring

```bash
scripts/backup.sh                      # -> backups/careeragent-<timestamp>/ {db.dump, data.tar.gz}
scripts/restore.sh backups/careeragent-20261127T101500Z
```

A backup holds the database (jobs, pipeline, drafts, settings) and the `data` volume (your resumes, the token, and the
secret that decrypts your AI key). Keep it private. To move to a new computer: back up, copy the folder, clone this
repo there, `docker compose up -d`, then restore.

## Uninstalling

```bash
docker compose down          # stop; your data stays in the volumes
docker compose down -v       # stop and DELETE all data (database, resumes, token)
```

Then delete this folder, and remove the extension's local server in its Settings.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `localhost:8080` does not open | `docker compose ps`: all services `healthy`? `docker compose logs api`. Port taken: set `CAREERAGENT_PORT=8090` in `.env`. |
| "Misdirected request" (421) | You opened it under a host name that is not in `ALLOWED_HOSTS`. Use `localhost`, or add the name (see `.env.example`). |
| AI test fails with the bridge | Is `node bridge/bridge.mjs` running? Base URL must be `http://host.docker.internal:8765/v1`, not `localhost`. On Linux a firewall (ufw) can block containers from reaching the host: `sudo ufw allow from 172.16.0.0/12 to any port 8765`. Start Docker before the bridge, so it finds the Docker network; its `listening on` line must include docker0's address (usually `172.17.0.1`), else set `BRIDGE_HOSTS=127.0.0.1,172.17.0.1`. The key is the bridge token (`node bridge/bridge.mjs --show-token`). |
| Bridge: "no supported CLI found" | The CLI must be on `PATH` in the shell that starts the bridge, and signed in (run it once by hand). |
| Bridge answers 504 | The CLI took longer than `BRIDGE_TIMEOUT_MS` (3 min). Check the CLI works by hand; raise the timeout. |
| Crawl finds 0 jobs | Settings → Self-host → Crawl runs shows each board's error. Boards that need a browser are marked `needs_browser`. |
| Extension: connection fails | URL `http://localhost:8080` (no trailing path), token copied whole, Chrome permission granted. |
| Start over | `docker compose down -v && docker compose up -d` (deletes everything). |

Still stuck: open an issue with `docker compose ps` and the last 50 lines of `docker compose logs` (check them for
anything private first).

## Security notes

- The app has **no login by default** because it only listens on `127.0.0.1`: anyone who can use this computer can
  use it, nobody else can reach it. Exposing it (LAN, a reverse proxy, a tunnel) is an explicit edit of
  `docker-compose.yml` and then **requires** `SELFHOST_PASSWORD`. Do not put it on the open internet.
- Requests with a foreign `Host` header are refused (DNS-rebinding guard); state changes need the app's own `Origin`
  (CSRF guard) or the extension's token. Postgres, Redis and the api are not published to the host.
- AI keys are encrypted with a secret kept in the `data` volume; backups contain both, so treat them like a password.
- The bridge: [docs/BRIDGE_SECURITY.md](docs/BRIDGE_SECURITY.md). Reporting a vulnerability: [SECURITY.md](SECURITY.md).

## FAQ

**Does it apply to jobs for me?** No, and it never will. The extension fills in forms with your saved answers and
AI-drafted text for you to read; you review and press Submit yourself. No auto-apply, no mass applications.

**Is it free?** Yes, MIT/AGPL open source. You pay only for the AI you choose (or nothing, with a free Gemini key, a
local model, or a subscription you already have). The hosted version at careeragent.fyi is a separate, paid service.

**What leaves my computer?** The crawler's requests to the boards you picked, your AI provider's API calls (with the
job and resume text they need), the daily catalog refresh (`CATALOG_URL`), and the weekly anonymous ping above.

**Can several people share one install?** It is built for one person. Each person should run their own.

**How is it built?** See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the self-host layout, the [design documentation](docs/design/README.md) for the full system design (architecture, API, web, extension, seeder, data model, flows, decisions), and each folder's README and AGENTS.md.

**Where did the old Python app go?** The first version (FastAPI + SQLite) is in this repo's early history. It is no
longer maintained.

## License

Each folder has its own license file: `api/`, `web/` and `seeder/` are AGPL-3.0; `extension/` and everything at the
top level (compose file, scripts, docs, the CLI bridge) are MIT, see [LICENSE](LICENSE).
