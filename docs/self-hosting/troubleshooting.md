---
title: "Troubleshoot a self-hosted CareerAgent install"
label: Troubleshooting
description: "Fixes for self-hosted CareerAgent problems: localhost:8080 not opening, misdirected request errors, the CLI bridge, empty crawls, the Chrome extension not connecting, and starting over."
date: 2026-11-30
updated: 2026-11-30
order: 9
---

Start with `docker compose ps` (every service should be `healthy`) and `docker compose logs api`.

## localhost:8080 does not open

- `docker compose ps`: are all services `healthy`? The api takes up to about 30 seconds to start after a rebuild.
- `docker compose logs api` shows why it is not.
- Port in use: set `CAREERAGENT_PORT=8090` in `.env`, then `docker compose up -d` ([configuration](configuration.md)).

## "Misdirected request" (421)

You opened the app under a host name that is not in `ALLOWED_HOSTS`. Use `localhost`, or add the name to `ALLOWED_HOSTS` in `.env` (the format is in [configuration](configuration.md#environment-variables)).

## The AI test fails with the bridge

- Is `node bridge/bridge.mjs` running?
- The base URL must be `http://host.docker.internal:8765/v1`, not `localhost`.
- The key is the bridge token: `node bridge/bridge.mjs --show-token`.
- On Linux a firewall (ufw) can block containers from reaching the host: `sudo ufw allow from 172.16.0.0/12 to any port 8765`.
- Start Docker before the bridge, so it finds the Docker network. Its `listening on` line must include docker0's address (usually `172.17.0.1`); otherwise set `BRIDGE_HOSTS=127.0.0.1,172.17.0.1`.

**"No supported CLI found"**: the CLI must be on `PATH` in the shell that starts the bridge, and signed in (run it once by hand).

**The bridge answers 504**: the CLI took longer than `BRIDGE_TIMEOUT_MS` (3 minutes). Check the CLI works by hand, or raise the timeout.

## AI buttons say "Add an AI key in Settings"

No provider is configured. Choose one in Settings → Self-host → AI and press *Test* ([AI options](ai-options.md)).

## A crawl finds 0 jobs

Settings → Self-host → Crawl runs shows each board's error. Boards that need a browser are marked `needs_browser` and are skipped. If many boards fail, check that the `crawler` container is healthy and can reach the internet (`docker compose logs crawler`). A board that keeps failing usually changed its ATS: [open an issue](https://github.com/koteshrv/career-agent/issues).

## The extension cannot connect

- The URL is `http://localhost:8080` (no trailing path), or your `CAREERAGENT_PORT`.
- The token is copied whole (`cas_...`) from Settings → Self-host → Connect extension. If you rotated it, use the new one.
- Chrome's permission for `localhost:8080` was granted. Choose *Local server* again to be asked once more.

## Start over

```bash
docker compose down -v && docker compose up -d
```

This deletes everything (database, resumes, token). [Back up](backup-restore.md) first if you want anything back.

## Still stuck

Open an [issue](https://github.com/koteshrv/career-agent/issues) with `docker compose ps` and the last 50 lines of `docker compose logs`. Check them for anything private first.
