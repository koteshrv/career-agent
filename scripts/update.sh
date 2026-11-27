#!/usr/bin/env bash
# Update to the newest images: backup first, pull, restart. The api migrates the database on start.
#   scripts/update.sh [--no-backup]
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${COMPOSE_PROJECT_NAME:-careeragent}

if [[ -d .git ]] && git diff --quiet HEAD -- docker-compose.yml 2>/dev/null; then
  echo "update: pulling this repo (compose file, scripts, bridge)"
  git pull --ff-only || echo "update: git pull failed, continuing with the current compose file" >&2
fi
if [[ ${1:-} != --no-backup ]] && docker compose -p "$PROJECT" ps --status running -q postgres | grep -q .; then
  scripts/backup.sh
fi
docker compose -p "$PROJECT" pull
docker compose -p "$PROJECT" up -d --wait --remove-orphans
docker image prune -f >/dev/null
echo "update: done. Running versions:"
docker compose -p "$PROJECT" images
