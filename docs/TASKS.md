# Tasks

Product implementation milestones remain TODO. Project-local Rust developer test tooling is implemented and is not extension validation; see [TESTING.md](TESTING.md).

## T01: Contracts

- [ ] Specify Rust server launch/connection, initialization and bounded client/engine exchanges.
- [ ] Define physical/projected positions, revisions and error handling without another parser.
- [ ] Keep client/platform packaging independent of compiler target selection.

## T02: Standard LSP client

- [x] Create the TypeScript package and VS Code extension metadata using Bun.
- [x] Connect engine diagnostics, definitions, completion, hover and document symbols over stdio.
- [ ] Add startup failure, disconnect, cancellation and broader Unicode position regressions.

## T03: Emme projection and interaction

- [ ] Implement multiple independent editable/read-only function boxes.
- [x] Add initial Emme TextMate syntax coloring.
- [x] Replace transparent call decorations with editable `emme:` documents, Rust-owned name/ID save conversion, projected definition targets and external-edit conflict checks.
- [x] Route reads, versioned edits, indexed queries and saves to the engine-owned live session. Apply version-checked engine projection notifications and cross-file diagnostic recovery; cover them with real Rust-process tests.
- [ ] Add a reversible projection so `fn_id`, `owner` and other engine records can be hidden without changing the canonical `.mw` source.
- [ ] Implement staged creation, save, tests, undo, conflict handling and draft recovery.
- [ ] Add live preference previews, optional mouse controls and keyboard commands without overriding paste.

## T04: Packaging and CI

- [x] Add persistent project-local test executor, its unit/integration suites, receipts and CI routing.
- [x] Run the configured Bun unit, integration, typecheck and build stages once package/source files exist.
- [x] Package Linux integration first, then Windows; test with the real Rust service. Linux vsix/tarball and native-channel installation measured 2026-11-25; Windows packaging is scripted (`scripts/install_windows.ps1`) but not yet measured on a Windows host.
- [ ] Verify the extension cannot bypass runtime authorization or create editor dependencies in production runtime builds.

## Projection/resource/save acceptance extension

Status: TODO implementation, owner-approved 2026-10-26.

- [ ] Render stable-ID call/resource operands with current labels; test declaration rename across simultaneous views without persistent caller rewrites or semantic revision changes.
- [ ] Stream revisioned edits; distinguish drafts, local retargeting and global rename, Unicode source maps and stale server responses.
- [ ] Display bounded save-queue/barrier states without closing other boxes or mistaking memory acceptance for durability.
- [ ] Route managed file rename/remap through authorized engine intents; reconcile already-completed native editor operations once; show missing mappings/candidates without auto-adoption or broad filesystem scans.
- [ ] Display inferred effects and contract dispositions without a duplicate parser/analyzer or authority/checkbox bypass. Persist unit and integration tests before claiming these features work.

## Engine v3 bridge alignment — 2026-11-25

- [x] Gate on reactive apiVersion 3; the engine's `emme/serviceInfo` now advertises it.
- [x] Replace `emme/definitionByName`/`emme/hoverByName` with standard position-based `textDocument/definition`/`textDocument/hover`; hover renders `contents`.
- [x] Consume reactive patches from the `updateProjection` response (`projections[]` with `expected_version`); the stdio server no longer pushes `emme/projectionChanged`.
- [x] Normalize `emme/stat` (`size`/`is_file`) into a full `vscode.FileStat`; document symbols read the v3 `id` field.
- [x] Integration suites rebuilt on the v3 single-canonical model (`[fn_conf ...]` + `fn<8hex>`), run against the real `emme-engine-lsp` binary; `bash scripts/ci.sh all` exit 0.
- [x] Packaging: `scripts/package_vsix.sh` (zip-based, no vsce), `scripts/install_vscode.sh` (native/flatpak/snap channels), `scripts/make_tar_dist.sh`, `scripts/install_windows.ps1`. Linux native channel measured end-to-end: `makoto.makoto-ts-lsp@0.1.0` installed with the release engine on `PATH`.
- [ ] Measure flatpak, snap and Windows channels on real hosts (scripts provided, environment-blocked here).

## Always-on daemon push, multi-block expansion, borders & Emme Explorer — 2026-11-26

- [x] Move Emme Explorer view (`emmeNamespaces`) to the top of VS Code's `explorer` container with **Criar Namespace** title action, showing only `main` (without `.mw`) and created Namespaces + mapped children.
- [x] Add virtual editable `emme-ns:` namespace tabs backed by `emme/readNamespaceBuffer` and `emme/updateNamespaceBuffer` with real-time `emme/treeChanged` Explorer refresh.
- [x] Rewrite inline expansion with pure testable `ExpansionStore` (`Map<string, ExpandedBlock[]>`, dynamic line tracking, zero Emme syntax regex in TS): `Ctrl+W` open/close-or-block-red, `Ctrl+S` save+verify+propagate keeping block open, `Esc` discard.
- [x] Add `src/decorations.ts` for persistent layered Red / Blue / Yellow borders reapplied on `onDidChangeVisibleTextEditors`.
- [x] Wire live daemon push notifications (`emme/nodeChanged`, `emme/treeChanged`, `emme/verificationResult`, `textDocument/publishDiagnostics`) into `src/extension.ts` + `src/expansion.ts` + `src/explorer.ts`.
- [x] Harden `src/protocol.ts` (16 MiB frame bound, O(N) cursor, header limit) and `src/engine-client.ts` (per-request timeout, write cleanup, clean shutdown, safe `consume()`).
- [x] Update `syntaxes/emme.tmLanguage.json` (8-hex IDs, 16-hex `ns`, typed numeric suffixes, `SECURE_POINTER_<N>`, PT-BR keywords) and fix `scripts/install_vscode.sh`.
- [x] Add unit suites (`tests/unit/expansion-state.test.ts`, `tests/unit/explorer-model.test.ts`, protocol error bounds) and real E2E AI-to-LSP push test (`tests/integration/ai-push-propagation.test.ts`).
