---
title: "Update a self-hosted CareerAgent install"
label: Updating
description: "Update a self-hosted CareerAgent to the latest release with scripts/update.sh: versions and image tags, pinning a release, migrations and rolling back."
date: 2026-11-30
updated: 2026-11-30
order: 7
---

```bash
scripts/update.sh
```

The script makes a [backup](backup-restore.md), moves your checkout to the newest release tag, pulls that release's three
images and restarts the stack, then prints the running versions. The database migrates itself when the api starts.
Releases and their notes are on the [releases page](https://github.com/koteshrv/career-agent/releases); breaking changes
are also in [docs/UPGRADING.md](../UPGRADING.md).

- `--no-backup` skips the backup.
- `--build` builds the images from your checkout instead of pulling them (forks, local changes).

By hand, the same thing is:

```bash
scripts/backup.sh
git fetch --tags && git checkout v0.2.0      # the release you want
docker compose pull && docker compose up -d
```

## Versions and image tags

Each release `vX.Y.Z` publishes multi-arch (amd64, arm64) images to `ghcr.io/koteshrv`:

| Tag | Meaning |
|---|---|
| `selfhost-X.Y.Z` | That exact release. `docker-compose.yml` pins this one through `CAREERAGENT_VERSION`. |
| `selfhost-X.Y` | The newest patch of that minor version. |
| `selfhost` | The newest release. |
| `selfhost-edge` | The tip of `main`, untested between releases. Not for an install you rely on. |

To pin a release without moving the checkout, set `CAREERAGENT_VERSION=X.Y.Z` in `.env`. The upstream images follow
moving tags (`pgvector/pgvector:pg16`, `redis:7-alpine`); pin them by `@sha256:` digest in `docker-compose.yml` for a fully
reproducible install.

## Roll back

An older api cannot read a database a newer one has migrated, so a rollback restores the backup taken before the update:

```bash
git checkout v<older version>
docker compose up -d
scripts/restore.sh <the backup update.sh made>
```

See [backup and restore](backup-restore.md).

## Updating the extension

The Chrome extension updates itself through the Chrome Web Store. After an update, check that *Test connection* is still green ([extension](extension.md)).
