---
title: "Back up and restore a self-hosted CareerAgent install"
label: Backup and restore
description: "Back up the CareerAgent database and data volume with scripts/backup.sh, restore with scripts/restore.sh, and move your install to a new computer."
date: 2026-11-30
updated: 2026-11-30
order: 8
---

## Back up

```bash
scripts/backup.sh                      # writes backups/careeragent-<timestamp>/ with db.dump and data.tar.gz
scripts/backup.sh /path/to/folder      # or to a folder you choose
```

The stack must be running. A backup holds:

- `db.dump`: the database (jobs, pipeline, drafts, settings), made with `pg_dump` while the stack runs.
- `data.tar.gz`: the `data` volume (your resumes, the extension token, and the secret that decrypts your AI key).
- `images.json`: the image versions that were running.

It is stored with owner-only permissions. Keep it private: it holds your resume and the secret for your AI key. If you set your own `POSTGRES_PASSWORD` or other values, copy `.env` too; it is not part of the backup.

`scripts/update.sh` makes a backup before it updates.

## Restore

```bash
scripts/restore.sh backups/careeragent-20261127T101500Z
```

This **replaces** the current database and data volume, so it asks you to confirm (`--yes` skips the question). It stops `web`, `api` and `crawler`, restores both parts, and starts everything again.

## Move to a new computer

1. Back up on the old computer and copy the backup folder (and `.env`, if you made one) to the new one.
2. Clone this repository there and start the stack: `docker compose up -d --build`.
3. Run `scripts/restore.sh <the copied folder>`.
