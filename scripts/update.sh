#!/usr/bin/env bash
# Update to the latest release: back up, move this checkout to the newest vX.Y.Z tag, pull that release's images, restart.
# The api migrates the database on start.
#   scripts/update.sh [--no-backup] [--build]
#     --build   build the images from this checkout instead of pulling the released ones (forks, local changes)
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${COMPOSE_PROJECT_NAME:-careeragent}
backup=1 build=0
for a in "$@"; do
  case $a in
    --no-backup) backup=0 ;;
    --build) build=1 ;;
    *) echo "usage: scripts/update.sh [--no-backup] [--build]" >&2; exit 2 ;;
  esac
done

if [[ $backup = 1 ]] && docker compose -p "$PROJECT" ps --status running -q postgres | grep -q .; then
  scripts/backup.sh
fi

if [[ -d .git ]]; then
  git fetch --quiet --tags origin || echo "update: could not reach GitHub, staying on the current checkout" >&2
  latest=$(git tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -1)
  if [[ -n $latest ]] && ! git checkout --quiet "$latest" 2>/dev/null; then
    echo "update: local changes stop the checkout of $latest; stash or commit them, or run with --build" >&2
    exit 1
  fi
  [[ -n $latest ]] && echo "update: on $latest"
fi

# A CAREERAGENT_VERSION pinned in .env would hold the images back: move it to this checkout's release.
version=$(sed -n 's/.*CAREERAGENT_VERSION:-\([0-9.]*\)}.*/\1/p' docker-compose.yml | head -1)
if [[ -n $version && -f .env ]] && grep -q '^CAREERAGENT_VERSION=' .env; then
  sed -i.bak "s/^CAREERAGENT_VERSION=.*/CAREERAGENT_VERSION=$version/" .env && rm -f .env.bak
fi

if [[ $build = 1 ]]; then
  scripts/build.sh
else
  docker compose -p "$PROJECT" pull --quiet web api crawler
fi
docker compose -p "$PROJECT" up -d --wait --remove-orphans
docker image prune -f >/dev/null
echo "update: done. Running versions:"
docker compose -p "$PROJECT" images
