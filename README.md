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
  <a href="#quickstart">Quickstart</a> · <a href="https://careeragent.fyi/docs">Docs</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> · <a href="extension/README.md">Extension</a> ·
  <a href="https://careeragent.fyi">Hosted version</a>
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
machine and the AI is your own (an API key, a local model, or the AI CLI subscription you already have). The same code
also runs the hosted service at [careeragent.fyi](https://careeragent.fyi).

## Quickstart

Needs Docker (Docker Desktop, or Docker Engine with the compose and buildx plugins) and about 5 GB of disk.

1. `git clone https://github.com/koteshrv/career-agent.git && cd career-agent`
2. `docker compose up -d --build` (the first build takes about 10 minutes)
3. Open <http://localhost:8080> and follow the setup wizard: AI, resume, job boards, first crawl.

No `.env` is needed. More: [Quickstart](docs/self-hosting/quickstart.md).

## Documentation

The self-hosting guide is published at **[careeragent.fyi/docs](https://careeragent.fyi/docs)** and lives in
[`docs/self-hosting/`](docs/self-hosting), so every change to it is a pull request.

| Page | Read it for |
|---|---|
| [Overview and requirements](docs/self-hosting/overview.md) | what runs, what it needs, how it differs from the hosted service |
| [Quickstart](docs/self-hosting/quickstart.md) | install with Docker Compose and the first-run wizard |
| [AI options](docs/self-hosting/ai-options.md) | API keys, local models, and your CLI subscription through the bridge |
| [Chrome extension](docs/self-hosting/extension.md) | connect the extension to your server |
| [The crawler](docs/self-hosting/crawler.md) | boards, presets, schedule, what it fetches |
| [Configuration](docs/self-hosting/configuration.md) | every environment variable and port |
| [Updating](docs/self-hosting/updating.md) | update, pin a version, roll back |
| [Backup and restore](docs/self-hosting/backup-restore.md) | keep your data safe, move to a new machine |
| [Troubleshooting](docs/self-hosting/troubleshooting.md) | fixes for the common problems |
| [Security](docs/self-hosting/security.md) | what is exposed, and how to expose it safely |
| [Telemetry](docs/self-hosting/telemetry.md) | what is sent, and how to turn it off |
| [Uninstall](docs/self-hosting/uninstall.md) | remove it and delete its data |
| [FAQ](docs/self-hosting/faq.md) | short answers |

Also: [architecture](docs/ARCHITECTURE.md), [upgrade notes](docs/UPGRADING.md), the [design documentation](docs/design/README.md).

## What is in the repo

| Folder | What | Stack | License |
|---|---|---|---|
| [`api/`](api) | API, auth, AI layer, ranking, resume tailoring, DB schema and migrations | Node 24, Fastify, Postgres (pgvector), Redis | AGPL-3.0 |
| [`web/`](web) | the web app (`VITE_APP_MODE=selfhosted` for this build) and the docs site | React 19, Vite, Tailwind | AGPL-3.0 |
| [`seeder/`](seeder) | the crawler, board catalog (`providers.json`) and ~240 ATS / career-site adapters | Python, Node | AGPL-3.0 |
| [`extension/`](extension) | Chrome extension: autofill, fit score, save and track (cloud, local-server and own-key modes) | TypeScript, WXT | MIT |
| [`bridge/`](bridge), `scripts/`, `docker-compose.yml` | the self-host stack and the CLI bridge | Node, shell | MIT |

## License

Each folder has its own license file: `api/`, `web/` and `seeder/` are AGPL-3.0; `extension/` and everything at the
top level (compose file, scripts, docs, the CLI bridge) are MIT, see [LICENSE](LICENSE).
