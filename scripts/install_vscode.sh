#!/usr/bin/env bash
# Install the Emme bridge into VS Code on Linux, detecting how the editor itself was installed:
# native (deb/tar/manual bin), flatpak or snap. Pass the engine binary with --engine to
# print the exact emme.enginePath setting to apply.
set -euo pipefail
cd "$(dirname "$0")/.."

vsix=""
engine=""
target="auto"
usage() {
  cat <<USAGE
usage: bash scripts/install_vscode.sh [--vsix FILE] [--engine PATH] [--target auto|native|flatpak|snap]
  --vsix    prebuilt package (default: build one via scripts/package_vsix.sh)
  --engine  path to emme-engine-lsp to report as emme.enginePath
  --target  force an editor channel instead of detecting it
USAGE
  exit 2
}
while [ $# -gt 0 ]; do
  case "$1" in
    --vsix) vsix="$2"; shift 2 ;;
    --engine) engine="$2"; shift 2 ;;
    --target) target="$2"; shift 2 ;;
    -h|--help) usage ;;
    *) usage ;;
  esac
done

if [ -z "$vsix" ]; then
  vsix="$(bash scripts/package_vsix.sh | sed -n 's/^vsix: //p')"
fi
[ -f "$vsix" ] || { echo "vsix not found: $vsix" >&2; exit 1; }
if [ -n "$engine" ]; then
  [ -x "$engine" ] || { echo "engine is not executable: $engine" >&2; exit 1; }
fi

detect() {
  case "$target" in
    native|flatpak|snap) echo "$target"; return ;;
  esac
  if command -v flatpak >/dev/null 2>&1 && flatpak info com.visualstudio.code >/dev/null 2>&1; then
    echo flatpak; return
  fi
  if command -v snap >/dev/null 2>&1 && snap list 2>/dev/null | grep -q '^code\b'; then
    echo snap; return
  fi
  echo native
}

channel="$(detect)"
echo "editor channel: $channel"

case "$channel" in
  native)
    cli="${CODE_BIN:-code}"
    command -v "$cli" >/dev/null || { echo "no 'code' CLI found; install VS Code (deb/tar) or set CODE_BIN" >&2; exit 1; }
    "$cli" --install-extension "$vsix" --force
    if [ -n "$engine" ]; then
      echo 'Apply to VS Code settings (Ctrl+Shift+P -> Preferences: Open User Settings JSON):'
      printf '{ "emme.enginePath": "%s" }\n' "$engine"
      if ! echo "$engine" | grep -q '^/'; then
        echo "note: native installs resolve PATH names; absolute paths are more robust."
      fi
    fi
    ;;
  flatpak)
    command -v flatpak >/dev/null || { echo "flatpak missing" >&2; exit 1; }
    flatpak run com.visualstudio.code --install-extension "$vsix" --force
    # The sandbox cannot execute host binaries by default. The supported layout is
    # copying the engine into the sandbox's own filesystem, then pointing the setting there.
    if [ -n "$engine" ]; then
      dest_dir="$HOME/.var/app/com.visualstudio.code/data/emme/bin"
      mkdir -p "$dest_dir"
      cp "$engine" "$dest_dir/emme-engine-lsp"
      chmod 700 "$dest_dir/emme-engine-lsp"
      sibling_headless="$(dirname "$engine")/emme-engine-headless"
      if [ -x "$sibling_headless" ]; then
        cp "$sibling_headless" "$dest_dir/emme-engine-headless"
        chmod 700 "$dest_dir/emme-engine-headless"
      fi
      echo "engine copied into the sandbox. Apply to settings:"
      printf '{ "emme.enginePath": "%s" }\n' "$dest_dir/emme-engine-lsp"
      echo "if projects live outside ~/.var, a sandbox permission change is needed; review it yourself before running:"
      echo "  flatpak override --user com.visualstudio.code --filesystem=home"
    fi
    ;;
  snap)
    command -v snap >/dev/null || { echo "snap missing" >&2; exit 1; }
    snap run code --install-extension "$vsix" --force
    if [ -n "$engine" ]; then
      echo "the snap confinement may block host binaries; prefer an absolute enginePath inside $HOME and:"
      echo "  snap connect code:home"
      printf '{ "emme.enginePath": "%s" }\n' "$engine"
    fi
    ;;
esac
echo "done. Reload the VS Code window (Developer: Reload Window)."
