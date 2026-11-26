#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
export TMPDIR="${TMPDIR:-$PWD/.tmp}"
export BUN_INSTALL_CACHE_DIR="${BUN_INSTALL_CACHE_DIR:-$PWD/.bun-cache}"
mkdir -p "$TMPDIR" "$BUN_INSTALL_CACHE_DIR"
manifest=tools/test-harness/Cargo.toml
target="$PWD/target/test-tools"

if [ "${1:-}" != "--internal" ]; then
  stage="${1:-all}"
  case "$stage" in tooling|unit|integration|check|build|all) ;; *)
    echo "usage: bash scripts/ci.sh [tooling|unit|integration|check|build|all]" >&2
    exit 2 ;;
  esac
  command -v timeout >/dev/null
  command -v sha256sum >/dev/null
  cargo build --quiet --locked --manifest-path "$manifest" --target-dir "$target"
  required=()
  case "$stage" in tooling|unit|integration) required=(--require-tests) ;; esac
  exec "$target/debug/test-harness" "${required[@]}" "$stage" -- bash scripts/ci.sh --internal "$stage"
fi

shift
stage="${1:-all}"
require_product() {
  if [ ! -f package.json ]; then
    echo "NOT_IMPLEMENTED: package.json is absent; tooling tests are not product validation" >&2
    exit 2
  fi
}
case "$stage" in
  tooling)
    bash -n scripts/ci.sh
    cargo fmt --manifest-path "$manifest" --check
    cargo test --locked --manifest-path "$manifest" --target-dir "$target"
    ;;
  unit|integration)
    require_product
    if ! find "tests/$stage" -type f \( -name '*.test.ts' -o -name '*.spec.ts' \) -print -quit 2>/dev/null | grep -q .; then
      echo "NOT_IMPLEMENTED: no $stage TypeScript test files" >&2
      exit 2
    fi
    bun test "./tests/$stage"
    ;;
  check)
    require_product
    bun run typecheck
    ;;
  build)
    require_product
    bun run build
    ;;
  all)
    for part in tooling unit integration check build; do
      bash scripts/ci.sh "$part"
    done
    ;;
  *) echo "unsupported internal stage" >&2; exit 2 ;;
esac
