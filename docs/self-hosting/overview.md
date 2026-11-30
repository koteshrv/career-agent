---
title: "Self-host CareerAgent: overview and requirements"
label: Overview
description: "What self-hosting CareerAgent gives you, what runs on your computer, and the requirements: Docker, about 5 GB of disk, and an AI of your choice."
date: 2026-11-30
updated: 2026-11-30
order: 1
---

CareerAgent is open source and runs on your own computer with one `docker compose up`. It finds jobs on the career sites of the companies you choose, ranks them against your resume, drafts tailored resumes and cover letters, and autofills applications for you to review and submit. Your data stays on your machine, and the AI is your own: an API key, a local model, or an AI CLI subscription you already pay for.

The same code also runs the hosted service at [careeragent.fyi](https://careeragent.fyi). Self-hosting is the same product for one person, with no account, no billing and no credits.

## What runs on your computer

Five containers, started by one compose file, plus an optional script on the host:

| Part | What it does |
|---|---|
| `web` | The web app (nginx serving the self-hosted build), on `http://localhost:8080`. It forwards `/v1` and `/health` to the api. |
| `api` | The API: search, ranking, resume tailoring, the AI layer, your pipeline and settings. Not published to the host. |
| `crawler` | Fetches the public job listings of the boards you pick, from your own internet connection. |
| `postgres` | The database (`pgvector/pgvector:pg16`). Not published to the host. |
| `redis` | Rate limits only. Nothing in it needs to survive a restart. |
| [CLI bridge](ai-options.md#use-your-cli-subscription-the-bridge) (optional) | `node bridge/bridge.mjs`, run on the host outside Docker, lets CareerAgent use the AI CLI you are signed in to. |

For the full layout, ports and volumes, see [docs/ARCHITECTURE.md](../ARCHITECTURE.md) on GitHub.

## Requirements

- **Docker**: Docker Desktop, or Docker Engine with the compose plugin. The `buildx` plugin is recommended; without it use `scripts/build.sh` ([quickstart](quickstart.md)).
- **Disk**: about 5 GB for the images and the database.
- **Time**: the first start builds three images from source, about 10 minutes.
- **A computer you keep on** while you want scheduled crawls to run (every 12 hours by default).
- **An AI, optional**: search, filters, the pipeline and autofill from your saved answers work without one. Scores, tailored resumes, drafts and chat need an AI. See [AI options](ai-options.md).
- **Chrome**, if you want the [extension](extension.md).

The stack is built for one person; each person should run their own.

## Next steps

1. [Install with Docker Compose](quickstart.md) and run the setup wizard.
2. [Choose an AI](ai-options.md).
3. [Connect the Chrome extension](extension.md).
4. Read [security](security.md) before you expose the app beyond your own computer.
