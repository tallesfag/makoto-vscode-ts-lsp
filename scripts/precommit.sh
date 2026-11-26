#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE_DIR="$ROOT/../makoto-emme-engine"

if [ -d "$ENGINE_DIR" ] && [ -f "$ENGINE_DIR/scripts/precommit.sh" ]; then
  exec bash "$ENGINE_DIR/scripts/precommit.sh"
fi

cd "$ROOT"
bash scripts/ci.sh tooling
bash scripts/ci.sh unit
bash scripts/ci.sh integration
if [ -x node_modules/.bin/tsc ] || command -v tsc >/dev/null 2>&1; then
  bash scripts/ci.sh check
fi
bun run build
