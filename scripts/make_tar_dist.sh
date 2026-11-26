#!/usr/bin/env bash
# Produce a portable tarball: vsix + engine binary + install scripts. Works for
# manual installs on any Linux channel (deb/tar/flatpak hosts) and as the carrier
# used by scripts/install_vscode.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

engine=""
while [ $# -gt 0 ]; do
  case "$1" in
    --engine) engine="$2"; shift 2 ;;
    *) echo "usage: bash scripts/make_tar_dist.sh [--engine path/to/emme-engine-lsp]" >&2; exit 2 ;;
  esac
done
[ -n "$engine" ] && { [ -x "$engine" ] || { echo "engine not executable: $engine" >&2; exit 1; }; }

vsix="$(bash scripts/package_vsix.sh | sed -n 's/^vsix: //p')"
version=$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' package.json | head -1)
arch="$(uname -m)"
name="makoto-emme-vscode-${version}-linux-${arch}"
stage="$(mktemp -d "${TMPDIR:-/tmp}/emme-dist-XXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/$name/bin"
cp "$vsix" "$stage/$name/"
cp scripts/install_vscode.sh scripts/package_vsix.sh "$stage/$name/"
[ -n "$engine" ] && cp "$engine" "$stage/$name/bin/emme-engine-lsp"
cat > "$stage/$name/INSTALL.txt" <<TEXT
1. Install the engine where the editor can reach it:
   - native VS Code: copy bin/emme-engine-lsp to ~/.local/bin (or set emme.enginePath).
   - flatpak VS Code: bash install_vscode.sh --engine "$HOME/.local/bin/emme-engine-lsp" (the script copies it into the sandbox).
2. Install the extension: bash install_vscode.sh --vsix ${vsix##*/}
3. Reload the window and open a .mw file.
$( [ -n "$engine" ] || echo "NOTE: packaged without the engine binary; step 1 is manual." )
TEXT
chmod +x "$stage/$name/bin/emme-engine-lsp" 2>/dev/null || true
chmod +x "$stage/$name"/*.sh
out="$PWD/dist/$name.tar.gz"
mkdir -p dist
tar -C "$stage" -czf "$out" "$name"
echo "dist: $out"
