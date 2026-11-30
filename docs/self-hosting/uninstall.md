---
title: "Uninstall self-hosted CareerAgent and delete its data"
label: Uninstall
description: "Stop CareerAgent, keep or delete your data volumes, and remove the extension's local server."
date: 2026-11-30
updated: 2026-11-30
order: 12
---

From the folder you cloned:

```bash
docker compose down          # stop; your data stays in the volumes
docker compose down -v       # stop and DELETE all data (database, resumes, token)
```

`down -v` cannot be undone. [Back up](backup-restore.md) first if you might want anything back.

Then:

1. Delete the cloned folder (it also holds any `backups/` and your `.env`).
2. Remove the images if you want the disk back: `docker compose down --rmi all` (or `docker image rm` the three `ghcr.io/koteshrv/career-agent-*` images).
3. In the Chrome extension's Settings, remove the **Local server**, or switch to another mode.
4. Stop the [CLI bridge](ai-options.md#use-your-cli-subscription-the-bridge) if it is running. Its token is in `~/.config/careeragent-bridge/token`; delete that folder to remove it.
