#!/usr/bin/env bash
# End-to-end smoke test of the self-host stack. No internet needed at test time, no real keys.
#   scripts/smoke.sh                 build the three images from ./api, ./web and ./seeder, run, assert, tear down
#   SMOKE_IMAGES=local scripts/smoke.sh  use images already built (API_IMAGE, WEB_IMAGE, CRAWLER_IMAGE) instead
# Checks (scripts/smoke/check.mjs): web 200, /health, login cookie + CSRF guard, /v1/selfhost/status, extension
# token, AI test against a stub OpenAI-compatible server, preset selection, a crawl against a local fixture board
# server, the fixture jobs in /v1/jobs, a resume upload.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

SMOKE_IMAGES=${SMOKE_IMAGES:-build}        # build | local
SMOKE_PORT=${SMOKE_PORT:-18080}
SMOKE_KEEP=${SMOKE_KEEP:-0}                 # 1 = leave the stack running after the test
PROJECT=${SMOKE_PROJECT:-careeragent-smoke}
# SMOKE_COMPOSE_EXTRA: one more overlay file, for local experiments only.
compose() { docker compose -p "$PROJECT" -f docker-compose.yml -f scripts/smoke/compose.smoke.yml ${SMOKE_COMPOSE_EXTRA:+-f "$SMOKE_COMPOSE_EXTRA"} "$@"; }

if [[ $SMOKE_IMAGES == build ]]; then
  TAG=smoke scripts/build.sh
  export API_IMAGE=careeragent-api:smoke WEB_IMAGE=careeragent-web:smoke CRAWLER_IMAGE=careeragent-crawler:smoke
fi

export CAREERAGENT_PORT=$SMOKE_PORT TELEMETRY=off CATALOG_URL= SELFHOST_PASSWORD= SELFHOST_TOKEN= SELFHOST_SECRET= ALLOWED_HOSTS=
cleanup() {
  local rc=$?
  if [[ $rc -ne 0 ]]; then
    echo "smoke: FAILED, last logs:" >&2
    compose ps -a >&2 || true
    compose logs --no-color --tail 60 >&2 || true
  fi
  [[ $SMOKE_KEEP == 1 ]] && { echo "smoke: stack left running (project $PROJECT, http://localhost:$SMOKE_PORT)"; exit $rc; }
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  exit $rc
}
trap cleanup EXIT

echo "smoke: starting stack on 127.0.0.1:$SMOKE_PORT"
compose up -d --wait --wait-timeout 300

if command -v node >/dev/null && node -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)'; then
  node scripts/smoke/check.mjs "http://localhost:$SMOKE_PORT"
else
  docker run --rm --network host -v "$ROOT/scripts/smoke:/smoke:ro" node:24.22.3-alpine node /smoke/check.mjs "http://localhost:$SMOKE_PORT"
fi
