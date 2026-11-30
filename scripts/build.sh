#!/usr/bin/env bash
# Build the three CareerAgent images from ./api, ./web and ./seeder with plain `docker build` (no buildx needed), under the
# names docker-compose.yml runs (the release names, or API_IMAGE / WEB_IMAGE / CRAWLER_IMAGE from the environment or .env),
# so the next `docker compose up -d` uses them instead of pulling.
#   scripts/build.sh            -> what `docker compose up -d --build` builds, for Docker without buildx
#   TAG=smoke scripts/build.sh  -> careeragent-api:smoke, careeragent-web:smoke, careeragent-crawler:smoke
set -euo pipefail
cd "$(dirname "$0")/.."
env_val() { [[ -f .env ]] && sed -n "s/^$1=//p" .env | tail -1 || true; }
if [[ -n ${TAG:-} ]]; then
  api=careeragent-api:$TAG web=careeragent-web:$TAG crawler=careeragent-crawler:$TAG
else
  v=${CAREERAGENT_VERSION:-$(env_val CAREERAGENT_VERSION)}
  v=${v:-$(sed -n 's/.*CAREERAGENT_VERSION:-\([0-9.]*\)}.*/\1/p' docker-compose.yml | head -1)}
  api=${API_IMAGE:-$(env_val API_IMAGE)}; api=${api:-ghcr.io/koteshrv/career-agent-api:selfhost-$v}
  web=${WEB_IMAGE:-$(env_val WEB_IMAGE)}; web=${web:-ghcr.io/koteshrv/career-agent-web:selfhost-$v}
  crawler=${CRAWLER_IMAGE:-$(env_val CRAWLER_IMAGE)}; crawler=${crawler:-ghcr.io/koteshrv/career-agent-crawler:selfhost-$v}
fi
echo "build: $api";     docker build -q --target selfhost -t "$api" api >/dev/null
echo "build: $web";     docker build -q -f web/Dockerfile.selfhost --build-arg VITE_APP_MODE=selfhosted -t "$web" web >/dev/null
echo "build: $crawler"; docker build -q --target selfhost -t "$crawler" seeder >/dev/null
