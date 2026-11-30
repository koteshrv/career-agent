#!/bin/sh
# Run the web checks under Node 24 (the host has 22, which cannot run the native-TypeScript tests).
# Usage: scripts/test-node24.sh [npm script ...]   default: test lint typecheck
cd "$(dirname "$0")/.." || exit 1
cmds=${*:-test lint typecheck}
run=""
for c in $cmds; do
  case $c in typecheck) run="$run && npx tsc -b" ;; *) run="$run && npm run $c" ;; esac
done
exec docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$(cd .. && pwd)":/repo -w /repo/web node:24-alpine sh -c "(npm ci --no-audit --no-fund >/dev/null 2>&1 || npm i --no-audit --no-fund >/dev/null 2>&1) ${run}"
