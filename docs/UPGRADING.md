# Upgrading

How to update, roll back and pin a version: [careeragent.fyi/docs/updating](https://careeragent.fyi/docs/updating)
([source](self-hosting/updating.md)). This file keeps the notes per release.

## Notes per release

### v0.1.0 (first self-host release)
- New stack: web + api + crawler + postgres + redis, replacing the old single-container Python app (in the early
  history of this repo). There is **no automatic migration** from the old SQLite database: export what you need from the old app
  (pipeline, notes) before switching; re-import your resume in `/setup`.
- The old `ghcr.io/koteshrv/career-agent-backend:main` image and port 8000 are gone; the app is on
  `http://localhost:8080`.
