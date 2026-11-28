#!/usr/bin/env bash
# End-to-end smoke test of the self-host stack. No internet needed at test time, no real keys.
#   scripts/smoke.sh                 build the three images from sibling checkouts, run, assert, tear down
#   SMOKE_IMAGES=pull scripts/smoke.sh   use the published :selfhost images instead of building
# Checks (scripts/smoke/check.mjs): web 200, /health, login cookie + CSRF guard, /v1/selfhost/status, extension
# token, AI test against a stub OpenAI-compatible server, preset selection, a crawl against a local fixture board
# server, the fixture jobs in /v1/jobs, a resume upload.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

SMOKE_IMAGES=${SMOKE_IMAGES:-build}        # build | pull
SMOKE_PORT=${SMOKE_PORT:-18080}
SMOKE_KEEP=${SMOKE_KEEP:-0}                 # 1 = leave the stack running after the test
PROJECT=${SMOKE_PROJECT:-careeragent-smoke}
# Sibling source checkouts (the worktree layout by default; CI sets these).
API_DIR=${API_DIR:-$ROOT/../sh-api}
WEB_DIR=${WEB_DIR:-$ROOT/../sh-web}
SEEDER_DIR=${SEEDER_DIR:-$ROOT/../sh-seeder}
API_DOCKERFILE=${API_DOCKERFILE:-Dockerfile}
WEB_DOCKERFILE=${WEB_DOCKERFILE:-Dockerfile.selfhost}
SEEDER_DOCKERFILE=${SEEDER_DOCKERFILE:-Dockerfile}
API_TARGET=${API_TARGET:-selfhost}        # without buildx the api Dockerfile's default is its last stage, the LaTeX worker
WEB_TARGET=${WEB_TARGET:-}
SEEDER_TARGET=${SEEDER_TARGET:-selfhost}

# SMOKE_COMPOSE_EXTRA: one more overlay file, for local experiments only.
compose() { docker compose -p "$PROJECT" -f docker-compose.yml -f scripts/smoke/compose.smoke.yml ${SMOKE_COMPOSE_EXTRA:+-f "$SMOKE_COMPOSE_EXTRA"} "$@"; }

build() { # name dir dockerfile target [build-args...]
  local name=$1 dir=$2 file=$3 target=$4; shift 4
  [[ -f "$dir/$file" ]] || { echo "smoke: $dir/$file not found (set API_DIR, WEB_DIR, SEEDER_DIR or the *_DOCKERFILE vars)" >&2; exit 2; }
  echo "smoke: building $name from $dir/$file${target:+ (target $target)}"
  docker build -q -t "careeragent-$name:smoke" -f "$dir/$file" ${target:+--target "$target"} "$@" "$dir" >/dev/null
}

if [[ $SMOKE_IMAGES == build ]]; then
  build api "$API_DIR" "$API_DOCKERFILE" "$API_TARGET"
  build web "$WEB_DIR" "$WEB_DOCKERFILE" "$WEB_TARGET" --build-arg VITE_APP_MODE=selfhosted
  build crawler "$SEEDER_DIR" "$SEEDER_DOCKERFILE" "$SEEDER_TARGET"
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

[[ $SMOKE_IMAGES == pull ]] && compose pull -q
echo "smoke: starting stack on 127.0.0.1:$SMOKE_PORT"
compose up -d --wait --wait-timeout 300

if command -v node >/dev/null && node -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)'; then
  node scripts/smoke/check.mjs "http://localhost:$SMOKE_PORT"
else
  docker run --rm --network host -v "$ROOT/scripts/smoke:/smoke:ro" node:24.22.3-alpine node /smoke/check.mjs "http://localhost:$SMOKE_PORT"
fi
