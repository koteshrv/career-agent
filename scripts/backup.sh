#!/usr/bin/env bash
# Back up a CareerAgent self-host install: the database and the data volume (token, secret, uploaded resumes).
#   scripts/backup.sh [dir]     default dir: ./backups/careeragent-<UTC timestamp>
# The stack must be running (postgres is dumped live with pg_dump, which is consistent on its own).
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${COMPOSE_PROJECT_NAME:-careeragent}
OUT=${1:-backups/careeragent-$(date -u +%Y%m%dT%H%M%SZ)}
mkdir -p "$OUT"
chmod 700 "$OUT"

echo "backup: database -> $OUT/db.dump"
docker compose -p "$PROJECT" exec -T postgres pg_dump -U careeragent -d careeragent -Fc > "$OUT/db.dump"

echo "backup: data volume -> $OUT/data.tar.gz"
docker run --rm -v "${PROJECT}_data:/data:ro" alpine:3.20.10 tar -C /data -czf - . > "$OUT/data.tar.gz"

docker compose -p "$PROJECT" images --format json > "$OUT/images.json" 2>/dev/null || true
chmod 600 "$OUT"/*
echo "backup: done. $OUT holds your AI key (encrypted) and its decryption secret: keep it private."
