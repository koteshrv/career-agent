#!/usr/bin/env bash
# Update: pull this repo, back up, rebuild the images from source, restart. The api migrates the database on start.
#   scripts/update.sh [--no-backup]
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${COMPOSE_PROJECT_NAME:-careeragent}

if [[ -d .git ]]; then
  echo "update: pulling this repo"
  git pull --ff-only || echo "update: git pull failed (local changes?), building the current checkout" >&2
fi
if [[ ${1:-} != --no-backup ]] && docker compose -p "$PROJECT" ps --status running -q postgres | grep -q .; then
  scripts/backup.sh
fi
scripts/build.sh
docker compose -p "$PROJECT" up -d --wait --remove-orphans
docker image prune -f >/dev/null
echo "update: done. Running versions:"
docker compose -p "$PROJECT" images
