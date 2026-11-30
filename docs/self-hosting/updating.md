---
title: "Update a self-hosted CareerAgent install"
label: Updating
description: "Update CareerAgent to the latest version with scripts/update.sh, how the database migrates itself, how to roll back, and how to pin a release."
date: 2026-11-30
updated: 2026-11-30
order: 7
---

```bash
scripts/update.sh
```

The script pulls this repository (fast-forward only), makes a [backup](backup-restore.md), rebuilds the three images from the new source, restarts the stack and prints the running versions. The database migrates itself when the api starts. The three images always come from the same checkout, so they share one database schema.

Pass `--no-backup` to skip the backup step. If `git pull` fails because of local changes, the script builds the checkout as it is.

Release notes and breaking changes per version are in [docs/UPGRADING.md](../UPGRADING.md).

## Roll back

An older api cannot read a database a newer one has migrated, so a rollback restores the backup that `update.sh` made:

```bash
git checkout <older commit>
scripts/build.sh && docker compose up -d
scripts/restore.sh <the backup update.sh made>
```

See [backup and restore](backup-restore.md).

## Pin a release

The CareerAgent images are built from your checkout, so a git tag or commit pins them. The upstream images follow moving tags (`pgvector/pgvector:pg16`, `redis:7-alpine`); pin them by `@sha256:` digest in `docker-compose.yml` for a fully reproducible install. The helper images used by the scripts are already pinned.

## Updating the extension

The Chrome extension updates itself through the Chrome Web Store. After an update, check that *Test connection* is still green ([extension](extension.md)).
