#!/usr/bin/env bash
# Build the three CareerAgent images from ./api, ./web and ./seeder with plain `docker build` (no buildx needed).
#   scripts/build.sh            -> careeragent-api:local, careeragent-web:local, careeragent-crawler:local
#   TAG=smoke scripts/build.sh  -> the same names with :smoke
# `docker compose up -d --build` does the same when your Docker has buildx (Docker Desktop does).
set -euo pipefail
cd "$(dirname "$0")/.."
TAG=${TAG:-local}
echo "build: api";     docker build -q --target selfhost -t "careeragent-api:$TAG" api >/dev/null
echo "build: web";     docker build -q -f web/Dockerfile.selfhost --build-arg VITE_APP_MODE=selfhosted -t "careeragent-web:$TAG" web >/dev/null
echo "build: crawler"; docker build -q --target selfhost -t "careeragent-crawler:$TAG" seeder >/dev/null
