---
title: "CareerAgent self-hosting configuration and environment variables"
label: Configuration
description: "Every .env setting for a self-hosted CareerAgent install: port, password, allowed hosts, tokens, database password, telemetry, crawler concurrency, catalog URL and image names."
date: 2026-11-30
updated: 2026-11-30
order: 6
---

A self-hosted install needs no configuration: the defaults give a private, localhost-only setup. To change a setting, copy the example file next to `docker-compose.yml` and edit it:

```bash
cp .env.example .env
```

Every line is optional. After editing `.env`, apply it with `docker compose up -d` (it recreates only the containers whose settings changed).

## Environment variables

| Variable | Default | What it does |
|---|---|---|
| `CAREERAGENT_PORT` | `8080` | The port on this computer. It is always bound to `127.0.0.1`. |
| `SELFHOST_PASSWORD` | empty | A login password for the app. Not needed on localhost. **Required** if you expose the app beyond this computer ([security](security.md)). |
| `ALLOWED_HOSTS` | `localhost`, `127.0.0.1`, each also with the port | The `Host` headers the app answers to (a DNS-rebinding guard). Any other name gets "421 Misdirected request". For LAN use, list them all, for example `localhost,127.0.0.1,localhost:8080,127.0.0.1:8080,myserver.lan,myserver.lan:8080`. |
| `SELFHOST_TOKEN` | generated | The extension's token. Generated on first start and kept in the `data` volume. Must look like `cas_` followed by 20 or more URL-safe characters. |
| `SELFHOST_SECRET` | generated | The secret that encrypts your AI key. At least 32 characters (`openssl rand -hex 32`). Losing it means entering your AI key again. |
| `POSTGRES_PASSWORD` | `careeragent` | The database password inside the Docker network (Postgres is never published to the host). Set a random one **before the first start**, for example `sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env`. Changing it later needs a manual `ALTER USER`. It lives only in `.env`, so [back up](backup-restore.md) `.env` too. |
| `TELEMETRY` | `on` | `off` stops the weekly anonymous ping. See [telemetry](telemetry.md). |
| `CRAWL_CONCURRENCY` | `3` | Boards fetched at once. Each site is still rate limited on its own. |
| `CATALOG_URL` | the catalog on GitHub | Where the daily board catalog refresh comes from. Set it empty (`CATALOG_URL=`) to use only the catalog bundled in the image. |
| `EXTENSION_ID` | the published extension's id | The Chrome extension id the server accepts. Change it only for a self-built extension. |
| `CAREERAGENT_VERSION` | the checkout's release, e.g. `0.1.0` | Which release's images to run (`selfhost-<version>` tags on ghcr.io). `scripts/update.sh` moves it. |
| `WEB_IMAGE`, `API_IMAGE`, `CRAWLER_IMAGE` | `ghcr.io/koteshrv/career-agent-*:selfhost-<version>` | Run other images instead, e.g. ones you built or a fork's. |

Tokens and secrets are generated on first start when you leave them empty, and persist in the `data` volume, so most people never set them.

## Where data lives

| Volume | Holds |
|---|---|
| `careeragent_pgdata` | the database: jobs, pipeline, drafts, settings |
| `careeragent_data` | `/data`: the extension token, the secret, uploaded resumes |

[Back up](backup-restore.md) both.

## Ports

| Where | Port | Who reaches it |
|---|---|---|
| `127.0.0.1:8080` on the host to the `web` container | `CAREERAGENT_PORT` | this computer only |
| `api` `:3000` | internal | the web container and the health check |
| `postgres` `:5432`, `redis` `:6379` | internal | `api` and the crawler |
| the [CLI bridge](ai-options.md#use-your-cli-subscription-the-bridge) `:8765` | `BRIDGE_PORT` | containers, through `host.docker.internal` |

## Script settings

The helper scripts (`scripts/update.sh`, `backup.sh`, `restore.sh`) use the compose project name `careeragent`. Override it with `COMPOSE_PROJECT_NAME` if you started the stack under another name. `TAG=smoke scripts/build.sh` builds the images with another tag.
