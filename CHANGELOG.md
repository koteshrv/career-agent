# Changelog

All notable changes to CareerAgent's server stack (api, web app, crawler). The Chrome extension is versioned separately
(`ext-v*` releases). Versions follow [semantic versioning](https://semver.org); before 1.0, a minor version may include
breaking changes, which are always listed in [docs/UPGRADING.md](docs/UPGRADING.md).

## [0.1.0] - 2026-11-30

The first open-source release: the code that runs [careeragent.fyi](https://careeragent.fyi), self-hostable with one
`docker compose up`.

### Self-hosting
- One `docker-compose.yml` runs the web app, API, crawler, Postgres (pgvector) and Redis on your own computer, from
  published multi-arch images (amd64, arm64). Building from source stays one flag away (`--build`).
- First-run wizard: pick an AI (an API key, a local model, or an AI CLI subscription you already have), import your
  resume, choose company boards from a catalog of 1,600+, and run the first crawl.
- `scripts/update.sh` updates to the newest release with a backup first; `scripts/backup.sh` and `scripts/restore.sh`.
- Documentation at [careeragent.fyi/docs](https://careeragent.fyi/docs), from `docs/self-hosting/`.

### Product
- Jobs straight from company career sites, ranked against your resume with the skills you have and the ones a role
  still asks for; tailored resumes, cover letters and referral drafts grounded in your own experience.
- Chrome extension: fit score on any job page, one-click autofill, and tracking of what you applied to.
- In-app notifications: a bell for announcements, tips and new-match alerts.

### Hosted service (careeragent.fyi)
- Pro is a one-time ₹149 pass for 30 days with 200 AI credits; no subscription.
- Admins can send announcements to the notification bell and, optionally, by email (opt-outs respected), and see who
  viewed and clicked them.
- Where each new account came from (referring site or campaign tag) is recorded for the owner's sources report.
