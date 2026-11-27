# Architecture

```
 your browser ───────┐                                   ┌────────────── your computer (host) ──────────────┐
 the extension ──────┤ http://localhost:8080             │  node bridge/bridge.mjs  (optional, :8765)        │
                     ▼ (127.0.0.1 only)                  │   └─ claude / gemini / codex / agy (your login)   │
 ┌──────────────── docker compose (project "careeragent") ────────────────────────────────────────────────┐ │
 │  web  (nginx, :8080)  static UI; proxies /v1 and /health ──► api (Fastify, :3000, SELFHOST=1)            │ │
 │                                                              │  ├─ /data volume: token, secret, resumes   │ │
 │                                                              │  ├─ AI calls ──► your provider, or ────────┼─┘
 │                                                              │  │              host.docker.internal:8765
 │                                                              │  └─ weekly anonymous ping ──► api.careeragent.fyi
 │  crawler (seeder, CRAWLER_MODE=selfhost) ── reads selected boards / crawl requests, writes jobs ──┐       │
 │       └─► public ATS APIs and career pages (from your IP)                                         ▼       │
 │  postgres (pgvector:pg16, volume pgdata) ◄──────────────────────────── api reads/writes ── redis (limits) │
 └──────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **One origin.** Browser and extension talk only to `http://localhost:8080`; nginx in `web` forwards `/v1/*` and
  `/health` to `api`. No CORS for the web UI.
- **api and crawler share the database, not HTTP.** The api writes `selfhost_boards`, `selfhost_crawl_requests` and
  `selfhost_state` (schedule, AI config with the key encrypted, install id); the crawler writes `jobs`,
  `selfhost_catalog` and `selfhost_crawl_runs`. The api owns all DDL and migrates at boot; the crawler waits for
  `selfhost_state.schema_ready`.
- **AI** goes through one provider layer in the api (`gemini`, `openai_compat`, `anthropic`, `none`). The bridge is
  just an `openai_compat` endpoint on the host.

## Ports

| Where | Port | Who reaches it |
|---|---|---|
| host `127.0.0.1:8080` → web `:8080` | `CAREERAGENT_PORT` | this computer only (edit compose + set `SELFHOST_PASSWORD` for LAN) |
| api `:3000` | internal | web (proxy) and the healthcheck |
| postgres `:5432`, redis `:6379` | internal | api, crawler |
| bridge `:8765` on `127.0.0.1` + Docker gateway (e.g. `172.17.0.1`) | `BRIDGE_PORT` | containers via `host.docker.internal`, and this computer |

## Images and source

| Service | Image | Source repo | License |
|---|---|---|---|
| web | `ghcr.io/koteshrv/career-agent-web:selfhost` | career-agent-web (`Dockerfile.selfhost`, `VITE_APP_MODE=selfhosted`) | AGPL-3.0 |
| api | `ghcr.io/koteshrv/career-agent-api:selfhost` | career-agent-api (Dockerfile target `selfhost`, `SELFHOST=1`) | AGPL-3.0 |
| crawler | `ghcr.io/koteshrv/career-agent-seeder:selfhost` | career-agent-seeder (Dockerfile target `selfhost`) | AGPL-3.0 |
| postgres | `pgvector/pgvector:pg16` | upstream | PostgreSQL |
| redis | `redis:7-alpine` | upstream | |
| extension | Chrome Web Store | career-agent-extension | MIT |

Building them yourself (what `scripts/smoke.sh` does):

```bash
docker build --target selfhost -t careeragent-api:local     ../career-agent-api      # always pass --target: without
docker build -f Dockerfile.selfhost -t careeragent-web:local ../career-agent-web      # buildx the api's default stage
docker build --target selfhost -t careeragent-crawler:local ../career-agent-seeder   # is the LaTeX worker
```

Then set `API_IMAGE`, `WEB_IMAGE`, `CRAWLER_IMAGE` in `.env` to those tags.

## Volumes

| Volume | Holds | In backups |
|---|---|---|
| `careeragent_pgdata` | the database | `db.dump` (pg_dump) |
| `careeragent_data` | `/data`: `token`, `secret`, uploaded files | `data.tar.gz` |
