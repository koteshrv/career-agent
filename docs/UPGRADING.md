# Upgrading

`scripts/update.sh` backs up, pulls the newest images and restarts; the api migrates the database at boot. Pin a
version with `API_IMAGE=ghcr.io/koteshrv/career-agent-api:v0.1.0` (and `WEB_IMAGE`, `CRAWLER_IMAGE`) in `.env`.
Keep the three on the same release: they share the database schema.

Rolling back: set the previous version tags in `.env`, then `scripts/restore.sh <the backup update.sh made>` (an older
api cannot read a database a newer one migrated).

## Notes per release

### v0.1.0 (first self-host release)
- New stack: web + api + crawler + postgres + redis, replacing the old single-container Python app (`legacy-python`
  branch). There is **no automatic migration** from the old SQLite database: export what you need from the old app
  (pipeline, notes) before switching; re-import your resume in `/setup`.
- The old `ghcr.io/koteshrv/career-agent-backend:main` image and port 8000 are gone; the app is on
  `http://localhost:8080`.
