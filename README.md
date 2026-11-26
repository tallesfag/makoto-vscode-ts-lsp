# Makoto TypeScript LSP bridge

VS Code bridge for Emme. The extension is TypeScript, while parsing, diagnostics,
FunctionId resolution, graph assembly and language intelligence remain in the
Rust `emme-engine-lsp` process.

## Install for development

Requirements:

- Rust 2024 toolchain and Cargo;
- Bun;
- VS Code 1.90 or newer.

Build the Rust language service first (workspace `emme-host` package):

```bash
cargo build --release \
  --manifest-path ../makoto-emme-engine/Cargo.toml \
  -p emme-host --bin emme-engine-lsp
```

Install the bridge dependencies and build the extension:

```bash
cd makoto-vscode-ts-lsp
TMPDIR="$PWD/.tmp" BUN_INSTALL_CACHE_DIR="$PWD/.bun-cache" bun install
bun run typecheck
bun run build
```

The generated extension bundle is `dist/extension.js`. During development,
open this project in VS Code and use the extension host workflow to launch the
extension. The package is independent from the Emme runtime; the extension
starts the language service when an Emme workspace is open.

To launch it directly in a development Extension Host:

```bash
code --extensionDevelopmentPath="$PWD"
```

Press `F5` after opening the project if you prefer the VS Code debugger.

## Install the packaged extension (`.vsix`)

```bash
bash scripts/package_vsix.sh                       # builds dist/*.vsix with plain zip, no vsce
bash scripts/install_vscode.sh --engine <path>     # detects native/flatpak/snap VS Code channel
bash scripts/make_tar_dist.sh --engine <path>      # portable tarball: vsix + engine + scripts
```

Windows uses the same package via PowerShell:

```powershell
powershell -File scripts\install_windows.ps1 -EnginePath C:\path\emme-engine-lsp.exe
```

The Windows Store VS Code build was retired by Microsoft; use the User/System
installer (`winget install Microsoft.VisualStudioCode`) or the portable
directory build. Marketplace installation requires a published listing; the
local `.vsix` route works for every channel. Flatpak VS Code cannot execute
host binaries, so `install_vscode.sh --engine` copies the engine into the
sandbox data directory instead and prints the exact `emme.enginePath` to set.

## Configure the engine path

Set `emme.enginePath` in VS Code settings to the binary built above:

```json
{
  "emme.enginePath": "<path-to-makoto-emme-engine>/target/release/emme-engine-lsp",
  "emme.engineArgs": []
}
```

The default value is `emme-engine-lsp`, which works when the executable is on
`PATH`. `EMME_ENGINE_LSP` can also provide the path for development tooling.
The bridge starts `emme-engine-lsp` over stdio JSON-RPC, negotiates reactive editor API version 3 with live daemon push (`pushEvents: true`), and forwards projection reads, versioned changes, inline expansion saves, and virtual namespace tab edits. When `emme-engine-headless` is active for the workspace, any edit made by an AI agent (`emme-api`) or external editor pushes `emme/nodeChanged`, `emme/verificationResult`, and `emme/treeChanged` notifications immediately to VS Code without polling.

### Key UX workflows

- **Emme Explorer (top of Explorer sidebar)**: displays only `main` (without `.mw`) and created Namespaces + their mapped entities, separated natively from standard workspace files. Use **Criar Namespace** in the view title bar to create a namespace; click a namespace to open an editable `emme-ns:` virtual tab where typing a function immediately maps it into `<ns>/<id>.mw`.
- **Inline Expansion (`Ctrl+W` / `Ctrl+S` / `Esc`)**:
  - `Ctrl+W` outside an expanded block expands the target function inline for editing; `Ctrl+W` inside a clean expanded block closes it cleanly; `Ctrl+W` inside an unsaved expanded block blocks closing with a red border and red error message.
  - `Ctrl+S` inside an expanded block saves only that node, runs JIT `utest` + contracts, propagates changes across open tabs/Explorer, updates borders, and keeps the block open.
  - `Esc` discards unsaved inline edits and closes the block.
- **Layered Visual Borders**: Red (highest priority: failed `utest`/contract or blocked unsaved close), Blue left border (attached contract), Yellow border (missing `utest` unless `[test-warning='none']`; coexists with Blue).

The current server also exposes document symbols, completion, hover and
definition requests. The Rust library's `EditorSession` owns the documents,
identity registry, indexes and live ECS. The server routes requests to it;
it keeps no second document cache and never rebuilds an engine for a query.
TypeScript never parses Emme or manufactures graph links.

The package now contributes a TextMate grammar for Emme, so keywords, types,
strings, operators, comments and stable engine IDs are colored by VS Code.
Opening a clean `.mw` file switches to an editable `emme:` filesystem document.
Its contents come from the Rust engine's name projection: calls display
`increment(4)`, with normal character widths. Saving sends the edited text to
Rust, which lexes calls, restores stable IDs, validates the project, checks for
external edits and atomically replaces the physical `.mw`. Comments are not
rewritten. Invalid saves retain the dirty editor buffer and report the error.
Canonical `[fn_conf: ...]` records are hidden in the projected view; saves
restore them.

After updating, run **Developer: Reload Window** and reopen the `.mw` file.
The tab's URI uses `emme:`. **Emme: Open Editable Projection** also opens this
view explicitly. Dirty physical documents are preserved rather than switched.
Ctrl+click/F12 resolves a displayed function name to its projected declaration.
Projected edits are sent to Rust after a 35 ms debounce; navigation and completion
flush the pending buffer before querying. Requests are ordered per document.
Engine projection patches carry the expected editor version, so stale patches
cannot overwrite newer typing. Valid drafts update the
in-memory graph; invalid drafts retain the last valid graph and publish a
document-level diagnostic. No disk write occurs until Save. Precise diagnostic
source-map ranges and hidden declaration metadata remain pending.

Writing a new function in the editable projection does not require manually
adding `fn_id`. Once its name is followed by a header delimiter, Rust allocates an
XXH3 identity and keeps it through subsequent draft updates, body edits and
name-only renames. Save writes the metadata once into the canonical file.
Hover and completion can inspect a draft declaration before its body is valid.
Adding a missing function also rechecks retained callers and clears their
diagnostics without requiring another keystroke in those caller files.
Canonical files missing pre-existing identities still require explicit legacy
migration on load; editor creation does not weaken the canonical parser.

## Run the saved tests

```bash
bash scripts/ci.sh all
```

Unit tests cover framing, malformed projections, request ordering, stale patches
and Unicode edits. Integration tests launch the real release Rust engine and
exercise creation, navigation, cross-file label propagation, dependent-draft
recovery, canonical saves and conflicts. Build that service before CI; the
`EMME_ENGINE_LSP` environment variable can select another tested executable.
A small Bun fixture separately checks standard LSP initialization. The engine has its own API regression
for assembling an editor snapshot; the real binary can be tested with:

```bash
cargo test --offline --manifest-path ../makoto-emme-engine/Cargo.toml --bin emme-engine-lsp
cargo test --offline --manifest-path ../makoto-emme-engine/Cargo.toml --test lsp_api
```

Read [architecture](docs/ARCHITECTURE.md), [decisions](docs/DECISIONS.md) and
[tasks](docs/TASKS.md) for the boundary and remaining projection/editor work.
