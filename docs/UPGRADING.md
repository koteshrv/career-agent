# Upgrading

`scripts/update.sh` pulls this repo, backs up, rebuilds the images and restarts; the api migrates the database at
boot. The three images always come from the same checkout, so they share one database schema.

Rolling back: `git checkout <older commit>`, `scripts/build.sh && docker compose up -d`, then
`scripts/restore.sh <the backup update.sh made>` (an older api cannot read a database a newer one migrated).

## Notes per release

### v0.1.0 (first self-host release)
- New stack: web + api + crawler + postgres + redis, replacing the old single-container Python app (in the early
  history of this repo). There is **no automatic migration** from the old SQLite database: export what you need from the old app
  (pipeline, notes) before switching; re-import your resume in `/setup`.
- The old `ghcr.io/koteshrv/career-agent-backend:main` image and port 8000 are gone; the app is on
  `http://localhost:8080`.

## Pinning for a release
The CareerAgent images are built from the checkout, so a git tag or commit pins them. The upstream images follow
moving tags (`pgvector/pgvector:pg16`, `redis:7-alpine`); pin them by `@sha256:` digest in `docker-compose.yml` for a
fully reproducible install. The helper images in `scripts/` are pinned (`alpine:3.20.10`, `node:24.22.3-alpine`).
