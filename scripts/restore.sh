#!/usr/bin/env bash
# Restore a backup made by scripts/backup.sh. REPLACES the current database and data volume.
#   scripts/restore.sh <backup-dir> [--yes]
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${COMPOSE_PROJECT_NAME:-careeragent}
DIR=${1:?usage: scripts/restore.sh <backup-dir> [--yes]}
[[ -f "$DIR/db.dump" && -f "$DIR/data.tar.gz" ]] || { echo "restore: $DIR must contain db.dump and data.tar.gz" >&2; exit 2; }
if [[ ${2:-} != --yes ]]; then
  read -r -p "This replaces the current CareerAgent data with $DIR. Continue? [y/N] " a
  [[ $a == y || $a == Y ]] || exit 1
fi
c() { docker compose -p "$PROJECT" "$@"; }

echo "restore: stopping web, api, crawler"
c stop web api crawler
c up -d --wait postgres

echo "restore: data volume"
docker run --rm -i -v "${PROJECT}_data:/data" alpine:3.20.10 \
  sh -c 'find /data -mindepth 1 -delete && tar -C /data -xzpf -' < "$DIR/data.tar.gz"

echo "restore: database"
c exec -T postgres dropdb -U careeragent --if-exists --force careeragent
c exec -T postgres createdb -U careeragent careeragent
c exec -T postgres pg_restore -U careeragent -d careeragent --no-owner < "$DIR/db.dump"

echo "restore: starting everything"
c up -d --wait
echo "restore: done"
